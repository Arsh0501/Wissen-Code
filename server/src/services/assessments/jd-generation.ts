import { z } from 'zod';
import { runAgent } from '../../ai/gateway';
import { executeCode, getLanguageById, isMockMode } from '../execution/judge0';
import { validateQuestionSettings } from '../questions/candidate-payload';
import prisma from '../../database/prisma';

export const kind = 'jd-assessment';
const skill = z.string().trim().min(1).max(100);
export const slot = z.object({
  type: z.enum(['mcq', 'sql', 'coding', 'debugging']),
  skill,
  minutes: z.number().int().min(1).max(600),
  difficulty: z.enum(['easy', 'medium', 'hard']),
  compatible: z.boolean().optional(),
  bankId: z.number().int().positive().optional(),
});
export const requestSchema = z
  .object({
    role: z.string().trim().min(1).max(150),
    experience: z.string().max(100).optional(),
    domain: z.string().max(100).optional(),
    minutes: z.number().int().min(1).max(600),
    language: z.number().refine((id) => [71, 62, 54, 63].includes(id)),
    skills: z.array(skill).min(1).max(30),
    mode: z.enum(['hybrid', 'ai', 'bank']),
    items: z.array(slot).min(1).max(30),
  })
  .superRefine((r, ctx) => {
    if (r.items.reduce((a, b) => a + b.minutes, 0) > r.minutes)
      ctx.addIssue({ code: 'custom', message: 'Plan exceeds the time budget.' });
    if (r.items.some((i) => !r.skills.includes(i.skill)))
      ctx.addIssue({ code: 'custom', message: 'Select a skill from the job description.' });
    const ids = r.items.flatMap((i) => (i.bankId ? [i.bankId] : []));
    if (
      new Set(ids).size !== ids.length ||
      (r.mode === 'ai' && ids.length) ||
      (r.mode === 'bank' && ids.length !== r.items.length)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid question sources.' });
  });
export type Plan = z.infer<typeof requestSchema>;
type Slot = z.infer<typeof slot>;
const base = z.object({ title: z.string(), statement: z.string() });
const mcq = base.extend({
  options: z.array(z.string()),
  answerIndex: z.number(),
  explanation: z.string(),
});
const practical = base.extend({
  starter: z.string(),
  solution: z.string(),
  tests: z.array(
    z.object({ input: z.string(), expectedOutput: z.string(), isSample: z.boolean() }),
  ),
});
const example = z.object({ input: z.string(), expectedOutput: z.string() });
const programDraft = practical
  .omit({ tests: true })
  .extend({ sample: example, normal: example, boundary: example, regression: example });
function convertProgram(draft: z.infer<typeof programDraft>) {
  const { sample, normal, boundary, regression, ...program } = draft;
  return {
    ...program,
    tests: [sample, normal, boundary, regression].map((t, i) => ({ ...t, isSample: i === 0 })),
  };
}
const review = z.object({ approved: z.boolean(), reason: z.string(), answerIndex: z.number() });
type Content = z.infer<typeof mcq> | z.infer<typeof practical>;
export type Item = Slot & {
  status: 'pending' | 'generating' | 'checking' | 'ready' | 'failed';
  attempts: number;
  content?: Content;
  error?: string;
  review?: string;
  bankTitle?: string;
  bankVersion?: string;
};
export type Progress = { token: string; items: Item[]; assessmentId?: number };
class Defect extends Error {}
class Unavailable extends Error {}
function requireValid(ok: unknown, message: string) {
  if (!ok) throw new Defect(message);
}
export function choiceSettings(c: z.infer<typeof mcq>) {
  requireValid(
    c.options.length === 4 &&
      c.options.every((s) => s.trim()) &&
      new Set(c.options.map((s) => s.trim().toLowerCase())).size === 4 &&
      Number.isInteger(c.answerIndex) &&
      c.answerIndex >= 0 &&
      c.answerIndex < 4 &&
      c.explanation.trim(),
    'Provide four distinct choices, a valid answer index and explanation.',
  );
  return validateQuestionSettings('mcq', {
    options: c.options.map((text, i) => ({ id: String(i), text })),
    correctOptionIds: [String(c.answerIndex)],
    multiple: false,
    explanation: c.explanation,
  });
}
export async function checkProgram(
  c: z.infer<typeof practical>,
  type: Slot['type'],
  language: number,
  execute = executeCode,
  mock = isMockMode(),
) {
  if (mock) throw new Unavailable('Live Judge0 is required for practical verification.');
  const sql = type === 'sql';
  requireValid(
    c.starter.trim() && c.solution.trim() && c.starter.trim() !== c.solution.trim(),
    'Provide distinct starter and reference programs.',
  );
  requireValid(
    c.tests.length >= 4 &&
      c.tests.length <= 12 &&
      c.tests.some((t) => t.isSample) &&
      c.tests.some((t) => !t.isSample) &&
      new Set(c.tests.map((t) => t.input.trim())).size === c.tests.length &&
      c.tests.every(
        (t) =>
          t.expectedOutput.trim() && t.input.length <= 10000 && t.expectedOutput.length <= 10000,
      ),
    'Supply 4 to 12 distinct tests with nonempty outputs, both sample and hidden.',
  );
  let observedBug = false;
  for (let start = 0; start < c.tests.length; start += 4) {
    const results = await Promise.allSettled(
      c.tests.slice(start, start + 4).map(async (t, offset) => {
        const i = start + offset;
        for (const code of type === 'debugging' ? [c.solution, c.starter] : [c.solution]) {
          const result = await execute({
            sourceCode: sql ? t.input + '\n' + code : code,
            languageId: sql ? 82 : language,
            stdin: sql ? '' : t.input,
            pollForResult: true,
            cpuTimeLimit: 5,
            memoryLimit: 256000,
          }).catch(() => {
            throw new Unavailable('Judge0 unavailable. Check the execution service and retry.');
          });
          if ([1, 2, 13].includes(result.status.id))
            throw new Unavailable('Judge0 did not return a final result. Retry verification.');
          const pass =
            result.status.id === 3 && (result.stdout ?? '').trim() === t.expectedOutput.trim();
          if (code === c.solution)
            requireValid(
              pass,
              'Reference failed case ' +
                (i + 1) +
                ': ' +
                (
                  result.compile_output ||
                  result.stderr ||
                  result.stdout ||
                  result.status.description
                ).slice(0, 300),
            );
          else {
            requireValid(result.status.id === 3, 'Buggy starter must compile and run.');
            if (!pass) observedBug = true;
          }
        }
      }),
    );
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  if (type === 'debugging')
    requireValid(observedBug, 'At least one test must expose the original bug.');
}
const instruction =
  'Create one original, unambiguous job-related assessment item for the requested role, skill, difficulty and time. Avoid the supplied titles. Keep the candidate statement free of answers. Correct all issues listed in feedback.';
const mcqPrompt =
  'Give four plausible unique options, exactly one correct, zero-based answerIndex, with a concise explanation.';
const codePrompt =
  ' Provide complete solution and starter plus exactly four distinct independent cases: sample, normal, boundary, regression. Each must have nonempty expectedOutput. No markdown fences in programs, no shell commands or external files. ';
function taskPrompt(type: Slot['type']) {
  if (type === 'sql')
    return 'Use SQLite. Describe the schema and the requested query in the statement. Starter is a SQL comment. Each input is a standalone CREATE TABLE and INSERT fixture terminated by semicolons. Use small unique integer data sets. Solution is a SELECT with deterministic ordering, no headers, pipe separated columns. Every fixture must yield at least one row.';
  return (
    'Use standard input and output. Specify exact I/O in statement. Java uses public class Main. ' +
    (type === 'debugging'
      ? 'Starter must be a runnable copy of the solution with a single logic error. Choose an inclusive threshold or boundary and make the starter exclude the exact boundary. Regression input MUST contain that value, so the buggy starter prints a different result. Check the difference by hand. Do not disclose the fix.'
      : 'Starter contains an incomplete implementation without the answer.')
  );
}
export async function generateItem(
  item: Item,
  plan: Plan,
  titles: string[],
  save: () => Promise<void>,
  ask = runAgent,
  verify = checkProgram,
) {
  const context = {
    role: plan.role,
    experience: plan.experience,
    domain: plan.domain,
    skill: item.skill,
    type: item.type,
    minutes: item.minutes,
    difficulty: item.difficulty,
    language: item.type === 'sql' ? 'SQLite' : getLanguageById(plan.language)?.name,
    avoid: titles,
    relatedSkills: plan.skills,
  };
  let feedback = '';
  if (item.content && 'tests' in item.content) {
    item.status = 'checking';
    await save();
    try {
      await verify(item.content, item.type, plan.language);
      item.status = 'ready';
      delete item.error;
      return;
    } catch (error) {
      if (!(error instanceof Defect)) {
        item.status = 'failed';
        item.error = 'Judge0 unavailable. Retry verification.';
        return;
      }
      feedback = error.message;
      delete item.content;
      delete item.review;
    }
  }
  for (let n = 0; n <= 3; n++) {
    item.status = 'generating';
    item.attempts = n + 1;
    await save();
    try {
      const content =
        item.type === 'mcq'
          ? await ask('jd_mcq', mcq, instruction + ' ' + mcqPrompt, { ...context, feedback })
          : convertProgram(
              await ask(
                'jd_practical',
                programDraft,
                instruction + codePrompt + taskPrompt(item.type),
                {
                  ...context,
                  feedback,
                },
              ),
            );
      requireValid(
        content.title.trim() &&
          content.statement.trim() &&
          !titles.some((t) => t.trim().toLowerCase() === content.title.trim().toLowerCase()),
        'Use a distinct title and a complete statement.',
      );
      item.status = 'checking';
      await save();
      if ('options' in content) choiceSettings(content);
      const audited = await ask(
        'jd_review',
        review,
        'Independently solve and review this assessment question. Reject ambiguity, incorrect examples, uncovered requested skill or unsuitable difficulty. For MCQ choose the single correct zero-based answerIndex independently. For programs use -1. Give a concise reason.',
        {
          ...context,
          question:
            'options' in content
              ? { title: content.title, statement: content.statement, options: content.options }
              : content,
        },
      );
      requireValid(audited.approved, audited.reason || 'Reviewer rejected this question.');
      if ('options' in content)
        requireValid(
          audited.answerIndex === content.answerIndex,
          'Independent answer disagreed. Rewrite the choices and correct answer.',
        );
      else {
        item.content = content;
        item.review = audited.reason;
        await save();
        await verify(content, item.type, plan.language);
      }
      item.content = content;
      item.review = audited.reason;
      item.status = 'ready';
      delete item.error;
      return;
    } catch (e) {
      if (e instanceof Defect || e instanceof z.ZodError || e instanceof SyntaxError) {
        delete item.content;
        delete item.review;
        feedback =
          e instanceof Defect
            ? e.message
            : 'Return all required fields in the requested structure.';
        if (n < 3) continue;
        item.error = feedback;
      } else
        item.error =
          e instanceof Unavailable
            ? e.message
            : (e as { status?: number }).status === 429
              ? 'AI rate limit reached. Retry later.'
              : 'AI request failed. Check provider settings and retry.';
      item.status = 'failed';
      return;
    }
  }
}

export async function processPlan(id: string, token: string) {
  const job = await prisma.aIJob.findFirst({
    where: { id, kind, status: { in: ['queued', 'running'] } },
  });
  if (!job) return;
  const progress = job.output as unknown as Progress;
  if (progress.token !== token) return;
  const plan = requestSchema.parse(job.input);
  async function save(status = 'running') {
    const result = await prisma.aIJob.updateMany({
      where: {
        id,
        kind,
        status: { in: ['queued', 'running'] },
        output: { path: ['token'], equals: token },
      },
      data: { output: progress, status },
    });
    if (!result.count) throw new Error('Generation was cancelled or replaced');
  }
  for (const item of progress.items) {
    if (item.bankId || item.status === 'ready' || item.status === 'failed') continue;
    const titles = progress.items.map((i) => i.bankTitle ?? i.content?.title ?? '').filter(Boolean);
    await generateItem(item, plan, titles, save);
    await save();
  }
  await save(progress.items.some((i) => i.status === 'failed') ? 'failed' : 'completed');
}
