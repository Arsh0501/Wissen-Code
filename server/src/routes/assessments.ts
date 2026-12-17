import { visibleStarters } from '../services/questions/function-starter';
import { PDFParse } from 'pdf-parse';
import { runAgent } from '../ai/gateway';
import multer from 'multer';
import { restartAssessment, restartAvailability } from '../services/assessments/restarts';
import { WorkflowError } from '../services/ai/structured-ai';
import { Router, Request, Response } from 'express';
import prisma from '../database/prisma';
import { computeEvaluation } from '../services/assessments/grading';
import { canAccessAssessment, guestAssessmentIds } from '../services/assessments/guest-access';
import { adminOnly } from '../middleware/adminOnly';
import { summarizeCandidates, aggregate } from '../services/assessments/stats';
import { availabilityError } from './attempts';
import { candidateRestrictionError } from '../services/assessments/assessment-policy';
import { requestAssessmentEvaluation } from '../services/assessments/manual-evaluation';
import { z } from 'zod';
import { parseQuestionFiles } from '../services/questions/question-file-import';

const router = Router();
const uploadQuestionFiles = multer({
  storage: multer.memoryStorage(),
  limits: { files: 25, fileSize: 50 * 1024 * 1024 },
});

const jdUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});
router.post('/job-description', adminOnly, jdUpload.single('file'), async (req, res) => {
  let text = String(req.body?.text ?? '');
  if (req.file) {
    if (/\.pdf$/i.test(req.file.originalname)) {
      try {
        const pdf = new PDFParse({ data: req.file.buffer });
        try {
          text = (await pdf.getText({ first: 12 })).text;
        } finally {
          await pdf.destroy();
        }
      } catch {
        return res
          .status(400)
          .json({ error: 'Could not read PDF. Paste the job description instead.' });
      }
    } else if (/\.(md|txt)$/i.test(req.file.originalname)) text = req.file.buffer.toString('utf8');
    else return res.status(400).json({ error: 'Use PDF, Markdown or plain text.' });
  }
  if (text.trim().length < 20 || text.length > 20000)
    return res
      .status(400)
      .json({ error: 'Provide 20 to 20,000 characters of readable job description text.' });
  if (req.file) return res.json({ text });
  try {
    const result = await runAgent(
      'job_skills',
      z.object({
        role: z.string(),
        skills: z.array(z.string()),
        experience: z.string(),
        domain: z.string(),
      }),
      'Extract the job title and up to 12 distinct technical skill names explicitly required for the role. Use short names suitable for matching question bank tags. Extract experience level and industry domain only if stated, using empty strings when unknown. Ignore personal information.',
      { text },
    );
    res.json({
      role: result.role.slice(0, 120),
      experience: result.experience.slice(0, 100),
      domain: result.domain.slice(0, 100),
      skills: result.skills
        .map((s) => s.trim().slice(0, 80))
        .filter(Boolean)
        .slice(0, 12),
    });
  } catch {
    return res
      .status(503)
      .json({ error: 'AI analysis unavailable. Enter the role and skills manually to continue.' });
  }
});
const STATUSES = ['draft', 'published', 'archived'];

router.post('/:id/evaluate', adminOnly, async (req, res, next) => {
  try {
    if ((req.user?.accessRole ?? req.user?.role) !== 'admin')
      return res
        .status(403)
        .json({ error: 'Only administrators can request assessment evaluation.' });
    const assessmentId = z.coerce.number().int().positive().parse(req.params.id);
    const input = z
      .object({ sessionId: z.number().int().positive().optional() })
      .strict()
      .parse(req.body ?? {});
    const summary = await requestAssessmentEvaluation(assessmentId, input.sessionId);
    res.status(summary.queued ? 202 : 200).json(summary);
  } catch (error) {
    if (error instanceof WorkflowError)
      return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

const questionSummaryInclude = {
  questions: {
    include: {
      question: {
        select: {
          id: true,
          title: true,
          difficulty: true,
          tags: true,
          questionType: true,
        },
      },
    },
    orderBy: { orderIndex: 'asc' as const },
  },
  _count: { select: { questions: true } },
};

function isAdmin(req: Request) {
  return req.user?.role === 'admin';
}

function availability(a: { status: string; startAt: Date | null; endAt: Date | null }) {
  if (a.status !== 'published') return a.status;
  const now = new Date();
  if (a.startAt && now < a.startAt) return 'upcoming';
  if (a.endAt && now > a.endAt) return 'closed';
  return 'open';
}

// Deterministic per-candidate shuffle so a reload shows the same order
function seededShuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function statsFor(assessmentIds: number[]) {
  const [links, submissions, sessions, assessments] = await Promise.all([
    prisma.assessmentQuestion.findMany({
      where: { assessmentId: { in: assessmentIds } },
      select: { assessmentId: true, questionId: true, marks: true },
    }),
    prisma.submission.findMany({
      where: {
        OR: [{ sessionId: null }, { session: { invalidatedAt: null } }],
        assessmentId: { in: assessmentIds },
      },
      select: {
        assessmentId: true,
        candidateName: true,
        questionId: true,
        score: true,
        createdAt: true,
        sessionId: true,
        status: true,
      },
    }),
    prisma.assessmentSession.findMany({
      where: { invalidatedAt: null, assessmentId: { in: assessmentIds } },
      select: {
        id: true,
        assessmentId: true,
        candidateName: true,
        candidateUserId: true,
        gradingStatus: true,
        startedAt: true,
        finishedAt: true,
      },
    }),
    prisma.assessment.findMany({
      where: { id: { in: assessmentIds } },
      select: { id: true, passingScore: true },
    }),
  ]);

  const result = new Map<number, ReturnType<typeof summarizeCandidates>>();
  for (const a of assessments) {
    result.set(
      a.id,
      summarizeCandidates(
        links.filter((l) => l.assessmentId === a.id),
        a.passingScore,
        submissions.filter((s) => s.assessmentId === a.id),
        sessions.filter((s) => s.assessmentId === a.id),
      ),
    );
  }
  return result;
}

async function candidateCounts(
  assessments: { id: number; allowedEmails: string }[],
  stats: Map<number, { name: string }[]>,
) {
  const [invites, users] = await Promise.all([
    prisma.inviteRedemption.findMany({
      select: {
        user: { select: { email: true } },
        invite: { select: { assessmentId: true } },
      },
    }),
    prisma.user.findMany({ select: { name: true, email: true } }),
  ]);
  const emailByName = new Map(users.map((u) => [u.name, u.email]));
  return new Map(
    assessments.map((a) => [
      a.id,
      new Set([
        ...JSON.parse(a.allowedEmails),
        ...invites.filter((r) => r.invite.assessmentId === a.id).map((r) => r.user.email),
        ...(stats.get(a.id) ?? []).map((c) => emailByName.get(c.name) ?? c.name),
      ]).size,
    ]),
  );
}

interface QuestionInput {
  questionId: number;
  marks?: number;
}

interface UploadedQuestionInput {
  tempId: number;
  title: string;
  statement: string;
  difficulty?: 'easy' | 'medium' | 'hard';
  questionType?: string;
  tags?: string[];
  timeLimit?: number;
  memoryLimit?: number;
  starterCodes?: { languageId: number; languageName: string; code: string }[];
  testCases?: { input: string; expectedOutput: string; isSample: boolean }[];
}

// Validates and normalises the create/update body. Returns an error string on failure.
function parseAssessmentBody(body: any, isUpdate: boolean) {
  const data: Record<string, any> = {};
  const errors: string[] = [];

  if (body.name !== undefined || !isUpdate) {
    if (typeof body.name !== 'string' || !body.name.trim()) errors.push('Name is required');
    else data.name = body.name.trim();
  }
  if (body.description !== undefined) data.description = String(body.description);
  if (body.instructions !== undefined) data.instructions = String(body.instructions);
  if (body.timeLimitMinutes !== undefined) {
    const t = Number(body.timeLimitMinutes);
    if (!Number.isInteger(t) || t < 1 || t > 600) errors.push('Time limit must be 1–600 minutes');
    else data.timeLimitMinutes = t;
  }
  if (body.passingScore !== undefined) {
    const p = Number(body.passingScore);
    if (!Number.isFinite(p) || p < 0 || p > 100) errors.push('Passing score must be 0–100');
    else data.passingScore = Math.round(p);
  }
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status))
      errors.push(`Status must be one of ${STATUSES.join(', ')}`);
    else data.status = body.status;
  }
  for (const key of ['startAt', 'endAt'] as const) {
    if (body[key] !== undefined) {
      if (body[key] === null || body[key] === '') data[key] = null;
      else {
        const d = new Date(body[key]);
        if (isNaN(d.getTime())) errors.push(`${key} is not a valid date`);
        else data[key] = d;
      }
    }
  }
  if (data.startAt && data.endAt && data.endAt <= data.startAt)
    errors.push('End time must be after start time');
  if (typeof body.recordReplay === 'boolean') data.recordReplay = body.recordReplay;
  if (body.shuffleQuestions !== undefined) data.shuffleQuestions = !!body.shuffleQuestions;
  if (body.showResults !== undefined) data.showResults = !!body.showResults;
  if (body.allowedLanguages !== undefined) {
    if (!Array.isArray(body.allowedLanguages)) errors.push('allowedLanguages must be an array');
    else data.allowedLanguages = JSON.stringify(body.allowedLanguages.map(Number));
  }

  if (body.difficulty !== undefined) {
    if (!['mixed', 'easy', 'medium', 'hard'].includes(body.difficulty))
      errors.push('Invalid difficulty');
    else data.difficulty = body.difficulty;
  }
  for (const key of [
    'questionTypes',
    'topics',
    'requiredSkills',
    'allowedEmails',
    'allowedDomains',
  ]) {
    if (body[key] !== undefined) {
      if (
        !Array.isArray(body[key]) ||
        body[key].some((v: unknown) => typeof v !== 'string' || !v.trim())
      )
        errors.push(`${key} must contain non-empty strings`);
      else {
        const values = [...new Set(body[key].map((v: string) => v.trim()))] as string[];
        if (
          key === 'questionTypes' &&
          (!values.length ||
            values.some(
              (v) => !['coding', 'debugging', 'mcq', 'sql', 'written', 'project'].includes(v),
            ))
        )
          errors.push('Select supported question types: coding, debugging');
        if (key === 'allowedEmails' && values.some((v) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)))
          errors.push('Invalid candidate email');
        if (key === 'allowedDomains' && values.some((v) => !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v)))
          errors.push('Invalid email domain');
        data[key] = JSON.stringify(
          values.map((v) =>
            ['allowedEmails', 'allowedDomains'].includes(key) ? v.toLowerCase() : v,
          ),
        );
      }
    }
  }
  for (const key of ['maxAttempts', 'questionCount']) {
    if (body[key] !== undefined) {
      const value = Number(body[key]);
      if (!Number.isInteger(value) || value < 1 || value > (key === 'maxAttempts' ? 10 : 100))
        errors.push(`${key} is outside the supported range`);
      else data[key] = value;
    }
  }

  // Accept `questions: [{questionId, marks}]` or the older `questionIds: number[]`
  let questions: QuestionInput[] | undefined;
  if (Array.isArray(body.questions)) questions = body.questions;
  else if (Array.isArray(body.questionIds))
    questions = body.questionIds.map((id: number) => ({ questionId: id }));
  if (questions) {
    const ids = questions.map((q) => Number(q.questionId));
    if (new Set(ids).size !== ids.length) errors.push('A question can only be added once');
    for (const q of questions) {
      if (
        q.marks !== undefined &&
        (!Number.isInteger(Number(q.marks)) || Number(q.marks) < 1 || Number(q.marks) > 1000)
      ) {
        errors.push('Marks must be a whole number between 1 and 1000');
        break;
      }
    }
  }
  // Accept optional inline uploaded questions (scoped privately to this assessment, never added to Question Bank)
  let uploadedQuestions: UploadedQuestionInput[] = [];
  if (body.uploadedQuestions !== undefined) {
    if (!Array.isArray(body.uploadedQuestions)) {
      errors.push('uploadedQuestions must be an array');
    } else {
      for (const uq of body.uploadedQuestions) {
        if (
          !uq ||
          !Number.isInteger(Number(uq.tempId)) ||
          Number(uq.tempId) >= 0 ||
          typeof uq.title !== 'string' ||
          !uq.title.trim() ||
          typeof uq.statement !== 'string' ||
          !uq.statement.trim()
        ) {
          errors.push('Each uploaded question must have a negative tempId, title, and statement');
          break;
        }
        uploadedQuestions.push({
          tempId: Number(uq.tempId),
          title: uq.title.trim(),
          statement: uq.statement.trim(),
          difficulty: ['easy', 'medium', 'hard'].includes(uq.difficulty) ? uq.difficulty : 'medium',
          questionType:
            typeof uq.questionType === 'string' && uq.questionType ? uq.questionType : 'coding',
          tags: Array.isArray(uq.tags) ? uq.tags.map(String) : [],
          timeLimit:
            Number.isFinite(Number(uq.timeLimit)) && Number(uq.timeLimit) > 0
              ? Number(uq.timeLimit)
              : 2,
          memoryLimit:
            Number.isFinite(Number(uq.memoryLimit)) && Number(uq.memoryLimit) > 0
              ? Number(uq.memoryLimit)
              : 256000,
          starterCodes: Array.isArray(uq.starterCodes) ? uq.starterCodes : [],
          testCases: Array.isArray(uq.testCases) ? uq.testCases : [],
        });
      }
    }
  }
  if (questions) {
    const tempIds = new Set(uploadedQuestions.map((u) => u.tempId));
    for (const q of questions) {
      if (Number(q.questionId) < 0 && !tempIds.has(Number(q.questionId))) {
        errors.push(`Missing uploaded question payload for tempId ${q.questionId}`);
        break;
      }
    }
  }
  if (!isUpdate && data.status === 'published' && (!questions || questions.length === 0)) {
    errors.push('Add at least one question before publishing');
  }

  return { data, questions, uploadedQuestions, error: errors.length ? errors.join('; ') : null };
}

function questionRows(questions: QuestionInput[]) {
  return questions.map((q, idx) => ({
    questionId: Number(q.questionId),
    orderIndex: idx,
    marks: q.marks !== undefined ? Number(q.marks) : 10,
  }));
}

// GET /api/assessments/dashboard — Admin overview: totals, per-assessment stats, recent activity
router.get('/dashboard', adminOnly, async (_req: Request, res: Response) => {
  try {
    const [assessments, questionCount, recentSessions] = await Promise.all([
      prisma.assessment.findMany({
        include: questionSummaryInclude,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.question.count(),
      prisma.assessmentSession.findMany({
        where: { invalidatedAt: null },
        orderBy: { startedAt: 'desc' },
        take: 20,
        include: { assessment: { select: { id: true, name: true } } },
      }),
    ]);

    const stats = await statsFor(assessments.map((a) => a.id));
    const counts = await candidateCounts(assessments, stats);
    const rows = assessments.map((a) => {
      const candidates = stats.get(a.id) ?? [];
      return {
        ...a,
        candidateCount: counts.get(a.id),
        availability: availability(a),
        stats: aggregate(candidates),
      };
    });

    const allCompleted = assessments.flatMap((a) =>
      (stats.get(a.id) ?? []).filter((c) => c.status === 'completed'),
    );
    const scoreBuckets = [0, 20, 40, 60, 80].map((lo) => ({
      range: `${lo}–${lo + 20}%`,
      count: allCompleted.filter(
        (c) =>
          c.overallScore >= lo && (lo === 80 ? c.overallScore <= 100 : c.overallScore < lo + 20),
      ).length,
    }));

    // Recent activity with scores filled in from the in-memory summaries
    const recent = recentSessions.map((s) => {
      const summary = (stats.get(s.assessmentId) ?? []).find((c) =>
        c.sessionId ? c.sessionId === s.id : c.name === s.candidateName,
      );
      return {
        candidateName: s.candidateName,
        candidateUserId: s.candidateUserId,
        assessmentId: s.assessmentId,
        assessmentName: s.assessment.name,
        startedAt: s.startedAt.toISOString(),
        finishedAt: s.finishedAt?.toISOString() ?? null,
        status: s.finishedAt ? 'completed' : 'in-progress',
        overallScore:
          s.finishedAt && !summary?.isProvisional ? (summary?.overallScore ?? null) : null,
        passed: s.finishedAt && !summary?.isProvisional ? (summary?.passed ?? null) : null,
      };
    });

    res.json({
      totals: {
        assessments: assessments.length,
        published: assessments.filter((a) => a.status === 'published').length,
        drafts: assessments.filter((a) => a.status === 'draft').length,
        questions: questionCount,
        ...aggregate(allCompleted),
        inProgress: rows.reduce((acc, r) => acc + r.stats.inProgress, 0),
        candidatesStarted: rows.reduce((acc, r) => acc + r.stats.candidatesStarted, 0),
      },
      assessments: rows,
      scoreDistribution: scoreBuckets,
      recentActivity: recent,
    });
  } catch (error) {
    console.error('Error building dashboard:', error);
    res.status(500).json({ error: 'Failed to load dashboard' });
  }
});

// GET /api/assessments — Admin: all assessments with stats. Candidate: published ones with their own status.
router.get('/', async (req: Request, res: Response) => {
  try {
    if (isAdmin(req)) {
      const assessments = await prisma.assessment.findMany({
        include: questionSummaryInclude,
        orderBy: { createdAt: 'desc' },
      });
      const stats = await statsFor(assessments.map((a) => a.id));
      const counts = await candidateCounts(assessments, stats);
      return res.json(
        assessments.map((a) => ({
          ...a,
          availability: availability(a),
          stats: aggregate(stats.get(a.id) ?? []),
          candidateCount: counts.get(a.id),
        })),
      );
    }

    const candidateName = req.user?.name || '';
    const allAttempts = await prisma.assessmentSession.findMany({
      where: { candidateName, candidateUserId: req.user!.id },
      select: {
        assessmentId: true,
        invalidatedAt: true,
        startedAt: true,
        finishedAt: true,
        durationMinutes: true,
        gradingStatus: true,
      },
      orderBy: { startedAt: 'desc' },
    });
    const sessions = allAttempts.filter((s) => !s.invalidatedAt);
    const restartGrants = await prisma.assessmentRestart.findMany({
      where: { candidateUserId: req.user!.id, consumedAt: null, revokedAt: null },
    });
    const sessionIds = sessions.map((s) => s.assessmentId);

    // Candidates also see closed/archived tests they already took, so they can view results.
    // Invite-link guests only see the tests they were invited to.
    const guestIds = req.user?.guest
      ? req.user.guestAssessmentId !== undefined
        ? [req.user.guestAssessmentId]
        : await guestAssessmentIds(req.user.id)
      : null;
    const assessments = await prisma.assessment.findMany({
      where: guestIds
        ? {
            id: { in: guestIds },
            OR: [{ status: 'published' }, { id: { in: sessionIds } }],
          }
        : { OR: [{ status: 'published' }, { id: { in: sessionIds } }] },
      include: { _count: { select: { questions: true } } },
      orderBy: { createdAt: 'desc' },
    });

    const rows = await Promise.all(
      assessments
        .filter((a) => !candidateRestrictionError(req.user!.email, a))
        .map(async (a) => {
          const grant = restartGrants.find((grant) => grant.assessmentId === a.id);
          const session = sessions.find((s) => s.assessmentId === a.id);
          const deadline = session
            ? session.startedAt.getTime() + (session.durationMinutes ?? a.timeLimitMinutes) * 60000
            : 0;
          const candidateStatus = !session
            ? 'not-started'
            : session.finishedAt || Date.now() > deadline
              ? 'completed'
              : 'in-progress';

          // Candidate's own score for finished tests — withheld when the admin turned results off
          let result = null;
          if (
            candidateStatus === 'completed' &&
            a.showResults &&
            session?.gradingStatus === 'completed'
          ) {
            const evaluation = await computeEvaluation(a.id, candidateName, req.user!.id);
            if (evaluation?.hasSubmissions || session?.finishedAt) {
              result = {
                percentage: evaluation?.percentage ?? 0,
                passed: evaluation?.passed ?? false,
                marksObtained: evaluation?.marksObtained ?? 0,
                totalMarks: evaluation?.totalMarks ?? 0,
                timeTakenSeconds: evaluation?.timeTakenSeconds ?? null,
              };
            }
          }

          return {
            id: a.id,
            name: a.name,
            description: a.description,
            timeLimitMinutes: a.timeLimitMinutes,
            passingScore: a.passingScore,
            startAt: a.startAt,
            endAt: a.endAt,
            showResults: a.showResults,
            status: a.status,
            availability:
              grant && !restartAvailability(a, grant.allowClosed) ? 'open' : availability(a),
            candidateStatus,
            maxAttempts: a.maxAttempts,
            attemptsUsed: allAttempts.filter((s) => s.assessmentId === a.id).length,
            canRetake:
              candidateStatus === 'completed' &&
              allAttempts.filter((s) => s.assessmentId === a.id).length < a.maxAttempts &&
              availability(a) === 'open',
            startedAt: session?.startedAt.toISOString() ?? null,
            finishedAt: session?.finishedAt?.toISOString() ?? null,
            remainingSeconds:
              candidateStatus === 'in-progress'
                ? Math.max(0, Math.floor((deadline - Date.now()) / 1000))
                : null,
            result,
            questions: [],
            _count: a._count,
            createdAt: a.createdAt,
            updatedAt: a.updatedAt,
          };
        }),
    );
    res.json(rows);
  } catch (error) {
    console.error('Error fetching assessments:', error);
    res.status(500).json({ error: 'Failed to fetch assessments' });
  }
});

// GET /api/assessments/:id — Admin: full config. Candidate: exam payload (sample tests only, config applied).
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id);
    const admin = isAdmin(req);

    const assessment = await prisma.assessment.findUnique({
      where: { id },
      include: {
        questions: {
          include: {
            question: {
              include: {
                starterCodes: true,
                testCases: admin ? true : { where: { isSample: true } },
                _count: { select: { testCases: true, starterCodes: true } },
              },
            },
          },
          orderBy: { orderIndex: 'asc' },
        },
      },
    });

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' });
    }

    if (admin) {
      const stats = await statsFor([id]);
      return res.json({
        ...assessment,
        availability: availability(assessment),
        stats: aggregate(stats.get(id) ?? []),
        candidates: stats.get(id) ?? [],
      });
    }

    if (!(await canAccessAssessment(req, id))) {
      return res.status(403).json({ error: 'You were not invited to this assessment' });
    }

    const restriction = candidateRestrictionError(req.user!.email, assessment);
    if (restriction) return res.status(403).json({ error: restriction });
    const candidateName = req.user?.name || '';
    const session = await prisma.assessmentSession.findFirst({
      where: {
        invalidatedAt: null,
        assessmentId: id,
        candidateName,
        candidateUserId: req.user!.id,
      },
      orderBy: { startedAt: 'desc' },
      select: { id: true },
    });
    const blocked = availabilityError(assessment);
    const restartGrant = await prisma.assessmentRestart.findFirst({
      where: { assessmentId: id, candidateUserId: req.user!.id, consumedAt: null, revokedAt: null },
    });
    if (
      blocked &&
      !session &&
      !(restartGrant && !restartAvailability(assessment, restartGrant.allowClosed))
    ) {
      return res.status(403).json({ error: blocked, availability: availability(assessment) });
    }

    // Apply configuration: allowed languages + question shuffling
    let allowed: number[] = [];
    try {
      allowed = JSON.parse(assessment.allowedLanguages);
    } catch {
      allowed = [];
    }
    let questions = assessment.questions.map((aq) => ({
      ...aq,
      question: {
        ...aq.question,
        starterCodes: visibleStarters(aq.question, allowed),
      },
    }));
    if (assessment.shuffleQuestions) {
      questions = seededShuffle(questions, `${id}:${req.user!.id}`);
    }

    res.json({
      ...assessment,
      availability: availability(assessment),
      questionsLocked: !session,
      questions: session
        ? questions
        : questions.map((aq, index) => ({
            ...aq,
            question: {
              ...aq.question,
              title: `Question ${index + 1}`,
              statement: '',
              settings: {},
              starterCodes: [],
              testCases: [],
            },
          })),
    });
  } catch (error) {
    console.error('Error fetching assessment:', error);
    res.status(500).json({ error: 'Failed to fetch assessment' });
  }
});

// POST /api/assessments/:id/start — Start or resume an assessment session (starts the timer)
router.post('/:id/start', async (req: Request, res: Response) => {
  try {
    const assessmentId = parseInt(req.params.id);
    const candidateName = req.user?.name || 'Anonymous';

    if (isNaN(assessmentId)) {
      return res.status(400).json({ error: 'assessmentId is required' });
    }

    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: {
        id: true,
        timeLimitMinutes: true,
        recordReplay: true,
        status: true,
        startAt: true,
        endAt: true,
        allowedEmails: true,
        allowedDomains: true,
        maxAttempts: true,
      },
    });

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' });
    }
    if (!(await canAccessAssessment(req, assessment.id))) {
      return res.status(403).json({ error: 'You were not invited to this assessment' });
    }

    const restriction = candidateRestrictionError(req.user!.email, assessment);
    if (restriction) return res.status(403).json({ error: restriction });
    const session = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${req.user!.id} FOR UPDATE`;
      const identity = { candidateUserId: req.user!.id };
      let session = await tx.assessmentSession.findFirst({
        where: { assessmentId, ...identity, invalidatedAt: null },
        orderBy: { startedAt: 'desc' },
        include: { drafts: true, _count: { select: { tabSwitches: true } } },
      });
      const grant = await tx.assessmentRestart.findFirst({
        where: { assessmentId, candidateUserId: req.user!.id, consumedAt: null, revokedAt: null },
        orderBy: { id: 'desc' },
      });
      const retake = req.body.retake === true;
      if (retake && session && !session.finishedAt)
        throw new WorkflowError('Finish the current attempt before retaking', 409);
      if (retake || !session) {
        const used = await tx.assessmentSession.count({
          where: { assessmentId, ...identity },
        });
        if (!grant && used >= assessment.maxAttempts)
          throw new WorkflowError('No assessment attempts remain', 403);
        const freshAssessment = await tx.assessment.findUniqueOrThrow({
          where: { id: assessmentId },
        });
        const blocked = grant
          ? restartAvailability(freshAssessment, grant.allowClosed)
          : availabilityError(freshAssessment);
        if (blocked) throw new WorkflowError(blocked, 403);
        session = await tx.assessmentSession.create({
          data: {
            assessmentId,
            candidateName,
            candidateUserId: req.user!.id,
            recordReplay: assessment.recordReplay,
            attemptNumber:
              ((
                await tx.assessmentSession.aggregate({
                  where: { assessmentId, ...identity },
                  _max: { attemptNumber: true },
                })
              )._max.attemptNumber ?? 0) + 1,
            durationMinutes: assessment.timeLimitMinutes,
          },
          include: { drafts: true, _count: { select: { tabSwitches: true } } },
        });
        if (grant)
          await tx.assessmentRestart.update({
            where: { id: grant.id },
            data: { consumedAt: new Date(), consumedSessionId: session.id },
          });
      }
      return session;
    });

    // We can just construct a sessionResponse manually without moving it
    const remainingSeconds = (startedAt: Date, timeLimitMinutes: number) => {
      const remainingMs = timeLimitMinutes * 60 * 1000 - (Date.now() - startedAt.getTime());
      return Math.max(0, Math.floor(remainingMs / 1000));
    };

    const sessionData = {
      sessionId: session.id,
      attemptNumber: session.attemptNumber,
      startedAt: session.startedAt.toISOString(),
      finishedAt: session.finishedAt?.toISOString() || null,
      timeLimitMinutes: session.durationMinutes ?? assessment.timeLimitMinutes,
      remainingSeconds: session.finishedAt
        ? 0
        : remainingSeconds(
            session.startedAt,
            session.durationMinutes ?? assessment.timeLimitMinutes,
          ),
      isFinished: !!session.finishedAt,
      drafts: session.drafts,
      tabSwitchCount: session._count?.tabSwitches ?? 0,
      tabSwitchLimit: 3, // MAX_TAB_SWITCHES
    };

    res.json(sessionData);
  } catch (error: any) {
    if (error instanceof WorkflowError)
      return res.status(error.status).json({ error: error.message });
    console.error('Error starting session:', error);
    res.status(500).json({ error: 'Failed to start session' });
  }
});

// Reset decisions are audit history, separate from current scores.
router.get('/:id/restarts', adminOnly, async (req, res, next) => {
  try {
    const rows = await prisma.assessmentRestart.findMany({
      where: { assessmentId: Number(req.params.id) },
      orderBy: { id: 'desc' },
    });
    res.json(rows);
  } catch (error) {
    next(error);
  }
});
router.post('/:id/candidates/:candidateId/restart', adminOnly, async (req, res, next) => {
  const assessmentId = Number(req.params.id),
    candidateId = Number(req.params.candidateId);
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
  if (
    !Number.isSafeInteger(assessmentId) ||
    assessmentId < 1 ||
    !Number.isSafeInteger(candidateId) ||
    candidateId < 1 ||
    !reason ||
    reason.length > 1000 ||
    (req.body.allowClosed !== undefined && typeof req.body.allowClosed !== 'boolean')
  )
    return res
      .status(400)
      .json({ error: 'Enter a reason (1-1000 characters) and valid candidate and assessment IDs' });
  try {
    const restart = await restartAssessment(
      assessmentId,
      candidateId,
      req.user!,
      reason,
      req.body.allowClosed === true,
    );
    res.json(restart);
  } catch (error) {
    if (error instanceof WorkflowError)
      return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

// GET /api/assessments/:id/candidates
router.get('/:id/candidates', adminOnly, async (req: Request, res: Response) => {
  try {
    const assessmentId = parseInt(req.params.id);
    if (isNaN(assessmentId)) {
      return res.status(400).json({ error: 'Invalid assessmentId' });
    }

    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: {
        id: true,
        name: true,
        timeLimitMinutes: true,
        passingScore: true,
        questions: { select: { questionId: true, marks: true } },
      },
    });

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' });
    }

    const [submissions, sessions] = await Promise.all([
      prisma.submission.findMany({
        where: { OR: [{ sessionId: null }, { session: { invalidatedAt: null } }], assessmentId },
        select: {
          candidateName: true,
          sessionId: true,
          status: true,
          score: true,
          createdAt: true,
          questionId: true,
        },
      }),
      prisma.assessmentSession.findMany({
        where: { invalidatedAt: null, assessmentId },
        select: {
          id: true,
          candidateUserId: true,
          gradingStatus: true,
          candidateName: true,
          finishedAt: true,
          startedAt: true,
        },
      }),
    ]);

    const candidateAccounts = await prisma.user.findMany({
      where: {
        OR: [
          { id: { in: sessions.flatMap((s) => (s.candidateUserId ? [s.candidateUserId] : [])) } },
          {
            name: {
              in: [
                ...sessions.map((s) => s.candidateName),
                ...submissions.map((s) => s.candidateName),
              ],
            },
          },
        ],
      },
      select: { id: true, name: true, email: true },
    });
    const emailById = new Map(candidateAccounts.map((u) => [u.id, u.email]));
    const accountsByName = new Map<string, typeof candidateAccounts>();
    for (const account of candidateAccounts) {
      accountsByName.set(account.name, [...(accountsByName.get(account.name) ?? []), account]);
    }

    const candidates = summarizeCandidates(
      assessment.questions,
      assessment.passingScore,
      submissions,
      sessions,
    )
      .map((c) => {
        const s = sessions.find((x) =>
          c.sessionId ? x.id === c.sessionId : x.candidateName === c.name,
        );
        return {
          ...c,
          email: c.candidateUserId
            ? (emailById.get(c.candidateUserId) ?? null)
            : accountsByName.get(c.name)?.length === 1
              ? accountsByName.get(c.name)![0].email
              : null,
          session: s
            ? {
                gradingStatus: s.gradingStatus,
                startedAt: s.startedAt.toISOString(),
                finishedAt: s.finishedAt?.toISOString() || null,
              }
            : null,
        };
      })
      .sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));

    const { questions: _q, ...assessmentInfo } = assessment;
    res.json({
      assessment: assessmentInfo,
      candidates,
      stats: aggregate(candidates),
    });
  } catch (error) {
    console.error('Error fetching assessment submissions:', error);
    res.status(500).json({ error: 'Failed to fetch submissions' });
  }
});

async function validateQuestionSelection(
  config: any,
  questions: QuestionInput[],
  uploadedQuestions: UploadedQuestionInput[] = [],
) {
  const existingIds = questions.map((q) => Number(q.questionId)).filter((id) => id > 0);
  const uploadedByTempId = new Map(uploadedQuestions.map((u) => [u.tempId, u]));
  const privateQuestions = existingIds.length
    ? await prisma.question.count({
        where: {
          id: { in: existingIds },
          ownerInterviewId: { not: null },
        },
      })
    : 0;
  if (privateQuestions) return 'Interview-private questions cannot be used in assessments';
  if (config.status !== 'published') return null;
  if (config.questionCount && config.questionCount !== questions.length)
    return 'Selected question count must match configured question count';
  const rows = existingIds.length
    ? await prisma.question.findMany({
        where: { id: { in: existingIds } },
        include: { _count: { select: { testCases: true } } },
      })
    : [];
  if (rows.length !== existingIds.length) return 'One or more selected questions no longer exist';
  const allQuestions = [
    ...rows.map((q) => ({
      difficulty: q.difficulty,
      questionType: q.questionType,
      tags: JSON.parse(q.tags) as string[],
      testCaseCount: q._count.testCases,
    })),
    ...questions
      .filter((q) => Number(q.questionId) < 0)
      .map((q) => {
        const uq = uploadedByTempId.get(Number(q.questionId))!;
        return {
          difficulty: uq.difficulty ?? 'medium',
          questionType: uq.questionType ?? 'coding',
          tags: uq.tags ?? [],
          testCaseCount: uq.testCases?.length ?? 0,
        };
      }),
  ];
  const types: string[] = JSON.parse(config.questionTypes || '["coding"]');
  const topics: string[] = JSON.parse(config.topics || '[]');
  if (
    allQuestions.some(
      (q) =>
        config.difficulty && config.difficulty !== 'mixed' && q.difficulty !== config.difficulty,
    )
  )
    return 'Selected questions must match the configured difficulty';
  if (allQuestions.some((q) => !types.includes(q.questionType)))
    return 'Selected questions must match the configured question types';
  if (
    topics.some(
      (topic) =>
        !allQuestions.some((q) =>
          q.tags.some((tag: string) => tag.toLowerCase() === topic.toLowerCase()),
        ),
    )
  )
    return 'Selected questions must cover every configured topic';
  if (
    allQuestions.some(
      (q) => ['coding', 'debugging', 'sql'].includes(q.questionType) && q.testCaseCount === 0,
    )
  )
    return 'Every published question needs test cases';
  return null;
}

async function resolveUploadedQuestions(
  tx: any,
  assessmentId: number,
  questions: QuestionInput[],
  uploadedQuestions: UploadedQuestionInput[],
): Promise<QuestionInput[]> {
  if (!uploadedQuestions.length || !questions.some((q) => Number(q.questionId) < 0)) {
    return questions;
  }
  const uploadedByTempId = new Map(uploadedQuestions.map((u) => [u.tempId, u]));
  const idMap = new Map<number, number>();
  for (const q of questions) {
    const tempId = Number(q.questionId);
    if (tempId >= 0 || idMap.has(tempId)) continue;
    const uq = uploadedByTempId.get(tempId);
    if (!uq) continue;
    const created = await tx.question.create({
      data: {
        title: uq.title,
        statement: uq.statement,
        questionType: uq.questionType ?? 'coding',
        difficulty: uq.difficulty ?? 'medium',
        tags: JSON.stringify(uq.tags ?? []),
        timeLimit: uq.timeLimit ?? 2,
        memoryLimit: uq.memoryLimit ?? 256000,
        ownerAssessmentId: assessmentId,
        starterCodes: uq.starterCodes?.length
          ? {
              create: uq.starterCodes.map((sc) => ({
                languageId: Number(sc.languageId),
                languageName: String(sc.languageName || 'Java'),
                code: String(sc.code ?? ''),
              })),
            }
          : undefined,
        testCases: uq.testCases?.length
          ? {
              create: uq.testCases.map((tc) => ({
                input: String(tc.input ?? ''),
                expectedOutput: String(tc.expectedOutput ?? ''),
                isSample: Boolean(tc.isSample),
              })),
            }
          : undefined,
      },
      select: { id: true },
    });
    idMap.set(tempId, created.id);
  }
  return questions.map((q) => ({
    ...q,
    questionId:
      Number(q.questionId) < 0 ? (idMap.get(Number(q.questionId)) ?? q.questionId) : q.questionId,
  }));
}

// POST /api/assessments/import-questions — Parse uploaded CSV, PDF, MD/TXT, or ZIP files without adding to Question Bank
router.post(
  '/import-questions',
  adminOnly,
  uploadQuestionFiles.array('files', 25),
  async (req: Request, res: Response) => {
    try {
      const files = req.files as Express.Multer.File[] | undefined;
      if (!files || files.length === 0) {
        return res
          .status(400)
          .json({ error: 'Please upload at least one file (.csv, .pdf, .md, .txt, or .zip)' });
      }
      const result = await parseQuestionFiles(
        files.map((f) => ({ originalname: f.originalname, buffer: f.buffer })),
      );
      res.json(result);
    } catch (error) {
      console.error('Error importing assessment question files:', error);
      res.status(500).json({ error: 'Failed to parse uploaded question files' });
    }
  },
);

// POST /api/assessments — Create a new assessment
router.post('/', adminOnly, async (req: Request, res: Response) => {
  try {
    const { data, questions, uploadedQuestions, error } = parseAssessmentBody(req.body, false);
    if (error) return res.status(400).json({ error });

    const configError = await validateQuestionSelection(data, questions ?? [], uploadedQuestions);
    if (configError) return res.status(400).json({ error: configError });
    const assessment = await prisma.$transaction(async (tx) => {
      const created = await tx.assessment.create({
        data: {
          ...(data as { name: string }),
        },
        select: { id: true },
      });
      if (questions?.length) {
        const resolved = await resolveUploadedQuestions(
          tx,
          created.id,
          questions,
          uploadedQuestions,
        );
        await tx.assessmentQuestion.createMany({
          data: questionRows(resolved).map((row) => ({
            ...row,
            assessmentId: created.id,
          })),
        });
      }
      return tx.assessment.findUnique({
        where: { id: created.id },
        include: questionSummaryInclude,
      });
    });

    res.status(201).json(assessment);
  } catch (error) {
    console.error('Error creating assessment:', error);
    res.status(500).json({ error: 'Failed to create assessment' });
  }
});

// PUT /api/assessments/:id — Update an assessment
router.put('/:id', adminOnly, async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id);
    const { data, questions, uploadedQuestions, error } = parseAssessmentBody(req.body, true);
    if (error) return res.status(400).json({ error });

    const existing = await prisma.assessment.findUnique({
      where: { id },
      include: { _count: { select: { questions: true } } },
    });
    if (!existing) return res.status(404).json({ error: 'Assessment not found' });

    const startAt = data.startAt !== undefined ? data.startAt : existing.startAt;
    const endAt = data.endAt !== undefined ? data.endAt : existing.endAt;
    if (startAt && endAt && endAt <= startAt) {
      return res.status(400).json({ error: 'End time must be after start time' });
    }
    const questionCount = questions ? questions.length : existing._count.questions;
    if ((data.status ?? existing.status) === 'published' && questionCount === 0) {
      return res.status(400).json({ error: 'Add at least one question before publishing' });
    }

    const selection =
      questions ??
      (await prisma.assessmentQuestion.findMany({
        where: { assessmentId: id },
        select: { questionId: true, marks: true },
      }));
    const configError = await validateQuestionSelection(
      { ...existing, ...data },
      selection,
      questions ? uploadedQuestions : [],
    );
    if (configError) return res.status(400).json({ error: configError });
    if (
      existing.status === 'published' &&
      (questions ||
        Object.keys(data).some((k) => !['status', 'showResults', 'description'].includes(k))) &&
      (await prisma.assessmentSession.count({ where: { assessmentId: id } }))
    ) {
      return res.status(409).json({
        error: 'This assessment has started attempts. Duplicate it to change exam configuration.',
      });
    }
    const assessment = await prisma.$transaction(async (tx) => {
      if (questions) {
        await tx.assessmentQuestion.deleteMany({ where: { assessmentId: id } });
        const resolved = await resolveUploadedQuestions(tx, id, questions, uploadedQuestions);
        await tx.assessmentQuestion.createMany({
          data: questionRows(resolved).map((row) => ({
            ...row,
            assessmentId: id,
          })),
        });
      }
      return tx.assessment.update({
        where: { id },
        data,
        include: questionSummaryInclude,
      });
    });

    res.json(assessment);
  } catch (error) {
    console.error('Error updating assessment:', error);
    res.status(500).json({ error: 'Failed to update assessment' });
  }
});

// POST /api/assessments/:id/duplicate — Copy config + questions into a new draft
router.post('/:id/duplicate', adminOnly, async (req: Request, res: Response) => {
  try {
    const source = await prisma.assessment.findUnique({
      where: { id: parseInt(req.params.id) },
      include: { questions: { orderBy: { orderIndex: 'asc' } } },
    });
    if (!source) return res.status(404).json({ error: 'Assessment not found' });

    const { id: _id, createdAt: _c, updatedAt: _u, questions, ...config } = source;
    if (
      await prisma.question.count({
        where: { id: { in: questions.map((q) => q.questionId) }, ownerInterviewId: { not: null } },
      })
    )
      return res
        .status(400)
        .json({ error: 'Interview-private questions cannot be copied into assessments' });
    const copy = await prisma.assessment.create({
      data: {
        ...config,
        name: `${source.name} (Copy)`,
        status: 'draft',
        questions: {
          create: questions.map((q) => ({
            questionId: q.questionId,
            orderIndex: q.orderIndex,
            marks: q.marks,
          })),
        },
      },
      include: questionSummaryInclude,
    });
    res.status(201).json(copy);
  } catch (error) {
    console.error('Error duplicating assessment:', error);
    res.status(500).json({ error: 'Failed to duplicate assessment' });
  }
});

// DELETE /api/assessments/:id — Delete an assessment
router.delete('/:id', adminOnly, async (req: Request, res: Response) => {
  try {
    await prisma.assessment.delete({
      where: { id: parseInt(req.params.id) },
    });
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting assessment:', error);
    res.status(500).json({ error: 'Failed to delete assessment' });
  }
});

export default router;
