import prisma from '../../database/prisma';

type Revision = { questionId: number; languageId: number; code: string };

export async function saveFrame(sessionId: number, revision: Revision, label = 'Saved draft') {
  const { questionId, languageId, code } = revision;
  if (typeof code !== 'string' || code.length > 100000 || !Number.isInteger(languageId)) return;
  const where = { sessionId, questionId };
  if (label === 'Saved draft') {
    const last = await prisma.replayFrame.findFirst({
      where,
      orderBy: { id: 'desc' },
      select: { code: true, languageId: true },
    });
    if (last ? last.code === code && last.languageId === languageId : !code) return;
  }
  await prisma.replayFrame.create({ data: { ...where, languageId, code, label } });
}

export function recordRun(body: any, userId: number | undefined, label: string) {
  const { sessionId, questionId, languageId, sourceCode } = body;
  if (!userId || !Number.isInteger(sessionId) || !Number.isInteger(questionId)) return;
  void prisma.assessmentSession
    .findFirst({
      where: {
        id: sessionId,
        candidateUserId: userId,
        recordReplay: true,
        invalidatedAt: null,
        finishedAt: null,
        assessment: {
          questions: {
            some: {
              questionId,
              question: { questionType: { in: ['coding', 'debugging', 'sql'] } },
            },
          },
        },
      },
      select: {
        id: true,
        startedAt: true,
        durationMinutes: true,
        assessment: { select: { timeLimitMinutes: true } },
      },
    })
    .then((s) => {
      if (
        s &&
        Date.now() <=
          s.startedAt.getTime() + (s.durationMinutes ?? s.assessment.timeLimitMinutes) * 60000
      )
        return saveFrame(s.id, { questionId, languageId, code: sourceCode }, label);
    })
    .catch(() => console.warn('Could not record run checkpoint'));
}
