import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import prisma from '../database/prisma';
import assessments from '../routes/assessments';
import attempts from '../routes/attempts';
import { gradingQueue, closeGradingQueue } from '../platform/jobs/grading-jobs';

test('only admins queue assessment-wide and individual evaluation; candidate resubmission cannot retrigger grading', async () => {
  const previous = process.env.GRADING_QUEUE_NAME;
  process.env.GRADING_QUEUE_NAME = `manual-evaluation-${randomUUID()}`;
  const exam = await prisma.assessment.create({
    data: { name: randomUUID(), status: 'published' },
  });
  const users = await Promise.all(
    Array.from({ length: 5 }, () =>
      prisma.user.create({
        data: {
          name: randomUUID(),
          email: `${randomUUID()}@test.invalid`,
          password: 'unused',
        },
      }),
    ),
  );
  const old = await prisma.assessmentSession.create({
    data: {
      assessmentId: exam.id,
      candidateUserId: users[0].id,
      candidateName: users[0].name,
      attemptNumber: 1,
      startedAt: new Date(Date.now() - 60000),
      finishedAt: new Date(),
    },
  });
  const sessions = await Promise.all(
    ['pending', 'failed', 'grading', 'completed', 'pending'].map((gradingStatus, i) =>
      prisma.assessmentSession.create({
        data: {
          assessmentId: exam.id,
          candidateUserId: users[i].id,
          candidateName: users[i].name,
          attemptNumber: i === 0 ? 2 : 1,
          gradingStatus,
          gradingStartedAt: gradingStatus === 'grading' ? new Date() : null,
          finishedAt: i === 4 ? null : new Date(),
        },
      }),
    ),
  );
  const legacy = await prisma.assessmentSession.create({
    data: {
      assessmentId: exam.id,
      candidateName: randomUUID(),
      finishedAt: new Date(),
    },
  });
  const invalid = await prisma.assessmentSession.create({
    data: {
      assessmentId: exam.id,
      candidateName: randomUUID(),
      finishedAt: new Date(),
      invalidatedAt: new Date(),
    },
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers['x-role'] || 'admin');
    req.user = {
      id: users[0].id,
      name: users[0].name,
      email: users[0].email,
      role:
        role === 'legacy-interviewer' ? 'admin' : (role as 'admin' | 'candidate' | 'interviewer'),
      ...(role === 'legacy-interviewer' ? { accessRole: 'interviewer' as const } : {}),
    };
    next();
  });
  app.use('/assessments', assessments);
  app.use('/attempts', attempts);
  app.use(
    (error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(error.status || 400).json({ error: error.message });
    },
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const root = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (body: unknown, role = 'admin') => {
    const response = await fetch(`${root}/assessments/${exam.id}/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-role': role },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const queue = gradingQueue();
  try {
    for (const role of ['candidate', 'interviewer', 'legacy-interviewer']) {
      assert.equal((await call({}, role)).status, 403);
      assert.equal((await call({ sessionId: sessions[0].id }, role)).status, 403);
    }
    assert.equal(await queue.getJob(`attempt-${sessions[0].id}`), undefined);
    const delayed = await queue.add(
      'grade',
      { sessionId: sessions[1].id },
      {
        jobId: `attempt-${sessions[1].id}`,
        delay: 60000,
      },
    );
    const originalPolicy = delayed.opts.backoff;
    const resubmit = await fetch(`${root}/attempts/${sessions[0].id}/submit`, {
      method: 'POST',
      headers: { 'x-role': 'candidate' },
    });
    assert.equal(resubmit.status, 202);
    assert.equal(await queue.getJob(`attempt-${sessions[0].id}`), undefined);
    assert.equal(await delayed.getState(), 'delayed');
    assert.equal((await call({ sessionId: old.id })).status, 409);
    assert.equal((await call({ sessionId: invalid.id })).status, 409);
    assert.equal((await call({ sessionId: -1 })).status, 400);
    const individual = await call({ sessionId: sessions[0].id });
    assert.equal(individual.status, 202);
    assert.equal(individual.body.queued, 1);
    assert.equal((await call({ sessionId: sessions[0].id })).body.alreadyQueued, 1);
    const retry = await call({ sessionId: sessions[1].id });
    assert.equal(retry.body.queued, 1);
    assert.equal(await delayed.getState(), 'waiting');
    const sameJob = (await queue.getJob(delayed.id!))!;
    assert.deepEqual(sameJob.opts.backoff, originalPolicy);
    const bulk = await call({});
    assert.equal(bulk.status, 202);
    assert.equal(bulk.body.queued, 1);
    assert.equal(bulk.body.alreadyQueued, 2);
    assert.equal(bulk.body.alreadyGrading, 1);
    assert.equal(bulk.body.completed, 1);
    assert.equal(bulk.body.notSubmitted, 1);
    assert.ok(await queue.getJob(`attempt-${legacy.id}`));
    assert.equal(await queue.getJob(`attempt-${old.id}`), undefined);
    assert.equal(await queue.getJob(`attempt-${invalid.id}`), undefined);
    const repeated = await Promise.all([call({}), call({})]);
    assert.ok(repeated.every((response) => response.body.queued === 0));
    assert.equal((await queue.getJobCounts('waiting')).waiting, 3);
    assert.equal(
      (await prisma.assessmentSession.findUniqueOrThrow({ where: { id: sessions[4].id } }))
        .finishedAt,
      null,
    );
    assert.equal(
      (await prisma.assessmentSession.findUniqueOrThrow({ where: { id: sessions[3].id } }))
        .gradingStatus,
      'completed',
    );
  } finally {
    await queue.obliterate({ force: true });
    await closeGradingQueue();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.assessment.delete({ where: { id: exam.id } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    if (previous === undefined) delete process.env.GRADING_QUEUE_NAME;
    else process.env.GRADING_QUEUE_NAME = previous;
  }
});
