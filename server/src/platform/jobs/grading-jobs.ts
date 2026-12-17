import { Queue } from 'bullmq';
import { redisConnection } from '../../ai/queue';
import prisma from '../../database/prisma';
let queue: Queue | undefined;
let connection: ReturnType<typeof redisConnection> | undefined;
export function asynchronousGrading() {
  return process.env.ASYNC_GRADING !== '0';
}
export function gradingQueue() {
  return (queue ??= new Queue(process.env.GRADING_QUEUE_NAME || 'wissen-grading', {
    connection: (connection ??= redisConnection()) as any,
    defaultJobOptions: {
      attempts: 6,
      backoff: { type: 'exponential', delay: Number(process.env.GRADING_RETRY_DELAY_MS || 60000) },
      removeOnComplete: 500,
      removeOnFail: 1000,
    },
  }));
}
export async function enqueueGrading(sessionId: number) {
  const queue = gradingQueue();
  const id = `attempt-${sessionId}`;
  const existing = await queue.getJob(id);
  if (existing && ['completed', 'failed'].includes(await existing.getState()))
    await existing.remove();
  await queue.add('grade', { sessionId }, { jobId: id });
}

// PostgreSQL is the durable submission record. Recover queue outages, lost jobs,
// exhausted retries and workers that stopped while grading without a browser retry.
export async function recoverPendingGrading(sessionIds?: number[]) {
  const stale = new Date(Date.now() - 15 * 60000);
  const sessions = await prisma.assessmentSession.findMany({
    where: {
      finishedAt: { not: null, lt: new Date(Date.now() - 10000) },
      invalidatedAt: null,
      ...(sessionIds ? { id: { in: sessionIds } } : {}),
      OR: [
        { gradingStatus: 'pending' },
        {
          gradingStatus: 'failed',
          OR: [{ gradingStartedAt: null }, { gradingStartedAt: { lt: stale } }],
        },
        { gradingStatus: 'grading', gradingStartedAt: { lt: stale } },
      ],
    },
    select: { id: true },
    orderBy: { finishedAt: 'asc' },
    take: 50,
  });
  for (const session of sessions) await enqueueGrading(session.id);
  return sessions.length;
}
export async function closeGradingQueue() {
  if (queue) {
    await queue.close();
    queue = undefined;
    connection?.disconnect();
    connection = undefined;
  }
}
