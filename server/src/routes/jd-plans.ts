import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import prisma from '../database/prisma';
import { adminOnly } from '../middleware/adminOnly';
import { jdQueue } from '../ai/queue';
import { runAgent } from '../ai/gateway';
import { aiConfigured } from '../ai/config';
import { getLanguageById } from '../services/execution/judge0';
import { WorkflowError } from '../services/ai/structured-ai';
import {
  choiceSettings,
  kind,
  processPlan,
  requestSchema,
  type Progress,
  type Item,
} from '../services/assessments/jd-generation';

const router = Router();
router.use(adminOnly);
async function dispatch(id: string, token: string) {
  const fail = () =>
    prisma.aIJob.updateMany({
      where: {
        id,
        status: { in: ['queued', 'running'] },
        output: { path: ['token'], equals: token },
      },
      data: { status: 'failed', error: 'Generation interrupted. Retry unfinished items.' },
    });
  if (!process.env.REDIS_URL) {
    void processPlan(id, token)
      .catch(fail)
      .catch(() => console.error('Could not update JD job'));
    return;
  }
  try {
    await jdQueue().add(kind, { id, token }, { jobId: token });
  } catch {
    await fail();
  }
}
const bankWhere = { ownerAssessmentId: null, ownerInterviewId: null };
router.post('/blueprint', async (req, res, next) => {
  try {
    const plan = requestSchema.parse(req.body);
    const fixed = plan.items.filter((i) => i.bankId);
    const available = plan.minutes - fixed.reduce((sum, i) => sum + i.minutes, 0);
    if (plan.mode === 'bank' || available < 1 || fixed.length >= 30)
      throw new WorkflowError('Reserve time for generated questions.');
    const result = await runAgent(
      'jd_blueprint',
      z.object({
        questions: z.array(
          z.object({
            type: z.enum(['coding', 'debugging', 'sql', 'mcq']),
            skill: z.string(),
            difficulty: z.enum(['easy', 'medium', 'hard']),
            minutes: z.number(),
          }),
        ),
      }),
      'Design only the generated portion of a hiring test. Use the supplied experience, domain and skill list. Choose each skill verbatim from skills. Preserve every skill in requiredCoverage and prefer uncovered skills. Keep the bank choices fixed and do not repeat them. The sum of generated minutes must be at most available, in positive integers. Use at most maxCount items. Typical minutes: MCQ 2, SQL 10, debugging 15, coding 20. SQL uses SQLite. Only suggest executable questions suitable for this starter language. Return no bank questions.',
      {
        role: plan.role,
        experience: plan.experience,
        domain: plan.domain,
        skills: plan.skills,
        starter: getLanguageById(plan.language)?.name,
        fixed,
        available,
        maxCount: 30 - fixed.length,
        requiredCoverage: [...new Set(plan.items.filter((i) => !i.bankId).map((i) => i.skill))],
        proposed: plan.items.filter((i) => !i.bankId),
      },
    );
    const checked = requestSchema.safeParse({ ...plan, items: [...fixed, ...result.questions] });
    const lostSkill = plan.items.some(
      (i) => !i.bankId && !result.questions.some((q) => q.skill === i.skill),
    );
    if (!checked.success || !result.questions.length || lostSkill)
      throw new WorkflowError(
        'AI suggestions did not fit the selected skills or duration. Your existing plan is unchanged.',
        422,
      );
    res.json({ items: checked.data.items });
  } catch (error) {
    if (error instanceof WorkflowError || error instanceof z.ZodError) return next(error);
    res.status(503).json({ error: 'AI planning is unavailable. Your existing plan is unchanged.' });
  }
});
router.post('/', async (req, res, next) => {
  try {
    const plan = requestSchema.parse(req.body);
    const needsAI = plan.items.some((i) => !i.bankId);
    if (needsAI && !aiConfigured())
      throw new WorkflowError('Configure an AI provider or choose Question bank only.', 503);
    const bank = await prisma.question.findMany({
      where: { ...bankWhere, id: { in: plan.items.flatMap((i) => (i.bankId ? [i.bankId] : [])) } },
      select: {
        id: true,
        title: true,
        questionType: true,
        updatedAt: true,
        _count: { select: { testCases: true } },
      },
    });
    const items: Item[] = plan.items.map((i) => {
      if (!i.bankId) return { ...i, status: 'pending', attempts: 0 };
      const found = bank.find((q) => q.id === i.bankId);
      if (!found || found.questionType !== i.type || (i.type !== 'mcq' && !found._count.testCases))
        throw new WorkflowError('Question bank changed. Refresh the plan.', 409);
      return {
        ...i,
        bankTitle: found.title,
        bankVersion: found.updatedAt.toISOString(),
        status: 'ready',
        attempts: 0,
      };
    });
    const token = randomUUID();
    const job = await prisma.aIJob.create({
      data: {
        kind,
        authorId: req.user!.id,
        input: plan,
        output: { items, token },
        status: needsAI ? 'queued' : 'completed',
      },
    });
    if (needsAI) await dispatch(job.id, token);
    res.status(202).json(job);
  } catch (error) {
    next(error);
  }
});
router.get('/', async (req, res, next) => {
  try {
    res.json(
      await prisma.aIJob.findMany({
        where: { kind, authorId: req.user!.id, status: { notIn: ['approved', 'cancelled'] } },
        orderBy: { updatedAt: 'desc' },
        take: 10,
        select: { id: true, input: true, status: true, updatedAt: true },
      }),
    );
  } catch (error) {
    next(error);
  }
});
router.get('/:id', async (req, res, next) => {
  try {
    const job = await prisma.aIJob.findFirst({
      where: { id: req.params.id, kind, authorId: req.user!.id },
    });
    if (!job) return res.sendStatus(404);
    res.json(job);
  } catch (error) {
    next(error);
  }
});
router.post('/:id/:action', async (req, res, next) => {
  try {
    const where = { id: req.params.id, kind, authorId: req.user!.id };
    const job = await prisma.aIJob.findFirst({ where });
    if (!job) return res.sendStatus(404);
    const progress = job.output as unknown as Progress;
    const plan = requestSchema.parse(job.input);
    const current = { ...where, status: job.status, updatedAt: job.updatedAt };
    const action = req.params.action;
    if (action === 'approve') {
      if (job.status === 'approved') return res.json({ id: progress.assessmentId });
      if (
        job.status !== 'completed' ||
        progress.items.some((i) => i.status !== 'ready' || (!i.bankId && !i.content))
      )
        throw new WorkflowError('Review all questions after verification finishes.', 409);
      const options = z
        .object({
          share: z.boolean(),
          instructions: z.string().max(20000),
          description: z.string().max(10000),
          recordReplay: z.boolean(),
        })
        .parse(req.body);
      const draft = await prisma.$transaction(async (tx) => {
        const claimed = await tx.aIJob.updateMany({ where: current, data: { status: 'approved' } });
        if (!claimed.count) throw new WorkflowError('Already updated. Refresh the plan.', 409);
        const assessment = await tx.assessment.create({
          data: {
            name: plan.role,
            status: 'draft',
            timeLimitMinutes: plan.minutes,
            description: options.description,
            instructions: options.instructions,
            recordReplay: options.recordReplay,
            requiredSkills: JSON.stringify(plan.skills),
            questionCount: progress.items.length,
            questionTypes: JSON.stringify([...new Set(progress.items.map((i) => i.type))]),
          },
        });
        for (const [orderIndex, item] of progress.items.entries()) {
          let questionId = item.bankId;
          if (questionId) {
            const exists = await tx.question.findFirst({
              where: { ...bankWhere, id: questionId, updatedAt: item.bankVersion },
            });
            if (!exists)
              throw new WorkflowError('A selected bank question changed. Rebuild the plan.', 409);
          } else {
            const c = item.content!;
            const language = getLanguageById(item.type === 'sql' ? 82 : plan.language)!;
            const created = await tx.question.create({
              data: {
                title: c.title,
                statement: c.statement,
                difficulty: item.difficulty,
                questionType: item.type,
                tags: JSON.stringify([item.skill]),
                ownerAssessmentId: options.share ? null : assessment.id,
                timeLimit: 5,
                ...('options' in c
                  ? { settings: choiceSettings(c) }
                  : {
                      starterCodes: {
                        create: {
                          languageId: language.id,
                          languageName: language.name,
                          code: c.starter,
                        },
                      },
                      testCases: { create: c.tests },
                    }),
              },
            });
            questionId = created.id;
          }
          await tx.assessmentQuestion.create({
            data: { assessmentId: assessment.id, questionId, orderIndex, marks: item.minutes },
          });
        }
        await tx.aIJob.update({
          where: { id: job.id },
          data: { output: { ...progress, assessmentId: assessment.id } },
        });
        return { id: assessment.id };
      });
      return res.json(draft);
    }
    if (['approved', 'cancelled'].includes(job.status))
      throw new WorkflowError('This plan is closed.', 409);
    if (action === 'cancel') {
      const result = await prisma.aIJob.updateMany({
        where: { ...where, status: { notIn: ['approved', 'cancelled'] } },
        data: { status: 'cancelled' },
      });
      if (!result.count) return res.sendStatus(409);
      return res.json({ status: 'cancelled' });
    }
    if (action === 'remove') {
      if (job.status !== 'failed' || plan.items.length < 2)
        throw new WorkflowError(
          'Only failed questions may be removed from a multi-question plan.',
          409,
        );
      const index = z.number().int().nonnegative().parse(req.body.index);
      if (progress.items[index]?.status !== 'failed')
        throw new WorkflowError('Select a failed question.');
      plan.items.splice(index, 1);
      progress.items.splice(index, 1);
      const status = progress.items.every((item) => item.status === 'ready')
        ? 'completed'
        : 'failed';
      const changed = await prisma.aIJob.updateMany({
        where: current,
        data: { output: progress, input: plan, status, error: null },
      });
      if (!changed.count) return res.sendStatus(409);
      return res.json({ status });
    }
    if (action !== 'retry' || !['completed', 'failed'].includes(job.status))
      throw new WorkflowError('Wait for the current batch to finish.', 409);
    const index = z.number().int().nonnegative().parse(req.body.index);
    const original = plan.items[index];
    if (!original || original.bankId) throw new WorkflowError('Select a generated question.');
    const old = progress.items[index];
    progress.items[index] =
      old.status === 'failed' && old.content
        ? { ...old, status: 'pending' }
        : { ...original, status: 'pending', attempts: 0 };
    progress.token = randomUUID();
    const claimed = await prisma.aIJob.updateMany({
      where: current,
      data: { output: progress, status: 'queued', error: null },
    });
    if (!claimed.count) return res.sendStatus(409);
    await dispatch(job.id, progress.token);
    res.json({ status: 'queued' });
  } catch (error) {
    next(error);
  }
});
export default router;
