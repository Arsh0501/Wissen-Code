import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { Worker, QueueEvents } from 'bullmq';
import prisma from '../database/prisma';
import attempts, { finalizeSession } from '../routes/attempts';
import submissions from '../routes/submissions';
import { redisConnection } from '../ai/queue';
import {
  gradingQueue,
  closeGradingQueue,
  recoverPendingGrading,
  asynchronousGrading,
} from '../platform/jobs/grading-jobs';
import type { executeCode } from '../services/execution/judge0';

test('submission succeeds during provider and queue outages; background retries and recovery publish results later', async () => {
  const previous = {
    async: process.env.ASYNC_GRADING,
    queue: process.env.GRADING_QUEUE_NAME,
    delay: process.env.GRADING_RETRY_DELAY_MS,
  };
  delete process.env.ASYNC_GRADING;
  assert.equal(asynchronousGrading(), true);
  process.env.GRADING_QUEUE_NAME = `async-grading-test-${randomUUID()}`;
  process.env.GRADING_RETRY_DELAY_MS = '1000';
  const user = await prisma.user.create({
    data: { name: randomUUID(), email: `${randomUUID()}@test.invalid`, password: 'unused' },
  });
  const question = await prisma.question.create({
    data: {
      title: 'Background echo',
      statement: 'Print input',
      difficulty: 'easy',
      testCases: {
        create: [1, 2].map((n) => ({
          input: String(n),
          expectedOutput: String(n),
          isSample: n === 1,
        })),
      },
    },
  });
  const exam = await prisma.assessment.create({
    data: {
      name: 'Background test',
      status: 'published',
      questions: { create: { questionId: question.id, marks: 10 } },
    },
  });
  const makeAttempt = (attemptNumber: number) =>
    prisma.assessmentSession.create({
      data: {
        assessmentId: exam.id,
        candidateName: user.name,
        candidateUserId: user.id,
        attemptNumber,
        drafts: {
          create: {
            questionId: question.id,
            languageId: 71,
            languageName: 'Python',
            code: 'print(input())',
            isAnswered: true,
          },
        },
      },
    });
  const session = await makeAttempt(1);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: user.id, name: user.name, email: user.email, role: 'candidate' };
    next();
  });
  app.use('/attempts', attempts);
  app.use('/submissions', submissions);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const root = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = (path: string, method = 'GET') => fetch(root + path, { method });
  const resultPath = `/submissions/${exam.id}/${encodeURIComponent(user.name)}`;
  const connection = redisConnection(true);
  const eventConnection = redisConnection(true);
  const events = new QueueEvents(process.env.GRADING_QUEUE_NAME!, {
    connection: eventConnection as any,
  });
  let worker: Worker | undefined;
  let providerDown = true;
  let executions = 0;
  const execute = (async (input) => {
    executions++;
    if (providerDown) throw new Error('Judge0 API error (530): Origin DNS error');
    return {
      stdout: input.stdin,
      stderr: null,
      compile_output: null,
      message: null,
      status: { id: 3, description: 'Accepted' },
      time: '0.01',
      memory: 100,
    };
  }) as typeof executeCode;
  try {
    await events.waitUntilReady();
    const response = await call(`/attempts/${session.id}/submit`, 'POST');
    assert.equal(response.status, 202);
    const accepted = await prisma.assessmentSession.findUniqueOrThrow({
      where: { id: session.id },
    });
    assert.ok(accepted.finishedAt);
    assert.equal(accepted.gradingStatus, 'pending');
    assert.equal(executions, 0);
    assert.equal((await call(`/attempts/${session.id}/submit`, 'POST')).status, 202);
    assert.equal(
      (
        await prisma.assessmentSession.findUniqueOrThrow({ where: { id: session.id } })
      ).finishedAt?.getTime(),
      accepted.finishedAt?.getTime(),
    );
    const queue = gradingQueue();
    const job = (await queue.getJob(`attempt-${session.id}`))!;
    assert.ok(job);
    const failedOnce = new Promise<void>((resolve) => {
      worker = new Worker(
        process.env.GRADING_QUEUE_NAME!,
        (job) => finalizeSession(job.data.sessionId, { execute }),
        { connection: connection as any },
      );
      worker.once('failed', () => resolve());
    });
    await failedOnce;
    assert.equal(executions, 1, 'Stop after the first infrastructure failure');
    const pending = await call(resultPath);
    assert.equal(pending.status, 202);
    const pendingBody = (await pending.json()) as any;
    assert.equal(pendingBody.resultsPending, true);
    assert.equal(pendingBody.gradingFailed, true);
    assert.equal(pendingBody.overallScore, undefined);
    providerDown = false;
    await job.waitUntilFinished(events, 15000);
    const graded = await call(resultPath);
    assert.equal(graded.status, 200);
    assert.equal(((await graded.json()) as any).overallScore, 100);
    assert.equal((await call(`/attempts/${session.id}/submit`, 'POST')).status, 200);

    // A saved submission survives queue failure and can be recovered without the candidate.
    const second = await makeAttempt(2);
    const originalAdd = queue.add;
    queue.add = async () => {
      throw new Error('Simulated Redis outage');
    };
    try {
      assert.equal((await call(`/attempts/${second.id}/submit`, 'POST')).status, 202);
    } finally {
      queue.add = originalAdd;
    }
    assert.equal((await call(resultPath)).status, 202);
    assert.equal(
      (await prisma.draftAnswer.findFirstOrThrow({ where: { sessionId: second.id } })).code,
      'print(input())',
    );
    await prisma.assessmentSession.update({
      where: { id: second.id },
      data: { finishedAt: new Date(Date.now() - 20000) },
    });
    assert.equal(await recoverPendingGrading([second.id]), 1);
    const recovered = (await queue.getJob(`attempt-${second.id}`))!;
    await recovered.waitUntilFinished(events, 15000);
    assert.equal(
      (await prisma.assessmentSession.findUniqueOrThrow({ where: { id: second.id } }))
        .gradingStatus,
      'completed',
    );

    const reset = await makeAttempt(3);
    await prisma.assessmentSession.update({
      where: { id: reset.id },
      data: { finishedAt: new Date(Date.now() - 20000), invalidatedAt: new Date() },
    });
    assert.equal(await recoverPendingGrading([reset.id]), 0);
    assert.equal(await queue.getJob(`attempt-${reset.id}`), undefined);
  } finally {
    await worker?.close();
    await events.close();
    await gradingQueue().obliterate({ force: true });
    await closeGradingQueue();
    connection.disconnect();
    eventConnection.disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.assessment.delete({ where: { id: exam.id } });
    await prisma.question.delete({ where: { id: question.id } });
    await prisma.user.delete({ where: { id: user.id } });
    for (const [key, value] of Object.entries({
      ASYNC_GRADING: previous.async,
      GRADING_QUEUE_NAME: previous.queue,
      GRADING_RETRY_DELAY_MS: previous.delay,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
