import prisma from '../../database/prisma';
import { WorkflowError } from '../ai/structured-ai';
import { enqueueGrading, gradingQueue } from '../../platform/jobs/grading-jobs';

export async function requestAssessmentEvaluation(assessmentId: number, sessionId?: number) {
  if (!(await prisma.assessment.findUnique({ where: { id: assessmentId }, select: { id: true } })))
    throw new WorkflowError('Assessment not found', 404);
  const sessions = await prisma.assessmentSession.findMany({
    where: { assessmentId, invalidatedAt: null },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      candidateUserId: true,
      candidateName: true,
      finishedAt: true,
      gradingStatus: true,
    },
  });
  // Only evaluate each candidate's current attempt, including legacy name-based accounts.
  const latest = new Map<string, (typeof sessions)[number]>();
  for (const session of sessions) {
    const key = session.candidateUserId
      ? `user:${session.candidateUserId}`
      : `legacy:${session.candidateName}`;
    if (!latest.has(key)) latest.set(key, session);
  }
  const selected = [...latest.values()].filter(
    (session) => sessionId === undefined || session.id === sessionId,
  );
  if (sessionId !== undefined && !selected.length)
    throw new WorkflowError(
      'The selected attempt is not the current assessment attempt. Refresh results.',
      409,
    );
  const summary = {
    requested: selected.length,
    queued: 0,
    alreadyQueued: 0,
    alreadyGrading: 0,
    completed: 0,
    notSubmitted: 0,
  };
  for (const selectedSession of selected) {
    const session = await prisma.assessmentSession.findUnique({
      where: { id: selectedSession.id },
    });
    if (!session || session.invalidatedAt)
      throw new WorkflowError('An attempt was reset during this request. Refresh results.', 409);
    if (!session.finishedAt) {
      summary.notSubmitted++;
      continue;
    }
    if (session.gradingStatus === 'completed') {
      summary.completed++;
      continue;
    }
    if (session.gradingStatus === 'grading') {
      summary.alreadyGrading++;
      continue;
    }
    const job = await gradingQueue().getJob(`attempt-${session.id}`);
    const state = await job?.getState();
    if (state === 'active') {
      summary.alreadyGrading++;
      continue;
    }
    if (state === 'delayed' && job) {
      // Expedite this existing retry without changing the worker or its retry policy.
      try {
        await job.promote();
        summary.queued++;
      } catch {
        const current = await job.getState();
        if (current === 'active') summary.alreadyGrading++;
        else if (['waiting', 'prioritized'].includes(current)) summary.alreadyQueued++;
        else
          throw new WorkflowError(
            'The retry changed while being queued. Refresh and try again.',
            409,
          );
      }
      continue;
    }
    if (state && !['failed', 'completed', 'unknown'].includes(state)) {
      summary.alreadyQueued++;
      continue;
    }
    await enqueueGrading(session.id);
    summary.queued++;
  }
  return summary;
}
