import { Queue } from 'bullmq';
import Redis from 'ioredis';
export function redisConnection(worker = false) {
  if (!process.env.REDIS_URL)
    throw Object.assign(new Error('Redis is not configured'), { status: 503 });
  const connection = new Redis(process.env.REDIS_URL, {
    maxRetriesPerRequest: worker ? null : 1,
    enableOfflineQueue: true,
    lazyConnect: true,
    connectTimeout: 5000,
    commandTimeout: worker ? undefined : 10000,
  });
  connection.on('error', (err) => console.error('Redis connection:', err.message));
  return connection;
}
let queue: Queue | undefined;
export function aiQueue() {
  return (queue ??= new Queue('wissen-ai', {
    connection: redisConnection() as any,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 500,
      removeOnFail: 1000,
    },
  }));
}
let plans: Queue | undefined;
export function jdQueue() {
  return (plans ??= new Queue('wissen-jd', {
    connection: redisConnection() as any,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 3000 },
      removeOnComplete: 50,
      removeOnFail: 50,
    },
  }));
}
export async function closeQueue() {
  if (plans) await plans.close();
  if (queue) await queue.close();
}
