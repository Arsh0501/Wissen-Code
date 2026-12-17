import 'dotenv/config';
import { Worker } from 'bullmq';
import { redisConnection } from '../ai/queue';
import { processPlan } from '../services/assessments/jd-generation';
import prisma from '../database/prisma';

export function startJDWorker() {
  const connection = redisConnection(true);
  const worker = new Worker(
    'wissen-jd',
    async (job) => {
      try {
        await processPlan(job.data.id, job.data.token);
      } catch (error) {
        if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1))
          await prisma.aIJob.updateMany({
            where: {
              id: job.data.id,
              status: { in: ['queued', 'running'] },
              output: { path: ['token'], equals: job.data.token },
            },
            data: { status: 'failed', error: 'Worker interrupted. Retry the unfinished question.' },
          });
        throw error;
      }
    },
    { connection: connection as any, concurrency: 1 },
  );
  worker.on('failed', (_job, error) => console.error('JD generation stopped:', error.message));
  return async () => {
    await worker.close();
    await connection.quit();
  };
}

if (require.main === module) {
  const close = startJDWorker();
  const stop = async () => {
    await close();
    await prisma.$disconnect();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
