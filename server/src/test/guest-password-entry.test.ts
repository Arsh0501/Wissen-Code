import 'dotenv/config';
// These regression cases deliberately exercise the synchronous compatibility path.
process.env.ASYNC_GRADING = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import prisma from '../database/prisma';
import auth, { createSessionForUser } from '../routes/auth';
import { promoteSubmittedGuest } from '../services/assessments/guest-completion';
import assessments from '../routes/assessments';
import attempts from '../routes/attempts';
import { publicInviteRoutes } from '../routes/invites';
import { authenticate, verifyAccessToken } from '../middleware/auth';

test('first invite creates reusable credentials; blocked logins preserve the active session and attempt', async () => {
  const stamp = randomUUID();
  const email = `password-guest-${stamp}@test.invalid`;
  const password = 'Candidate@123';
  const exams = await Promise.all(
    [1, 2].map(() =>
      prisma.assessment.create({ data: { name: stamp, status: 'published', maxAttempts: 1 } }),
    ),
  );
  const links = await Promise.all(
    exams.map((exam) =>
      prisma.inviteLink.create({
        data: { assessmentId: exam.id, token: randomUUID(), recipientEmail: email, maxUses: 1 },
      }),
    ),
  );
  const app = express();
  app.use(express.json());
  app.use('/auth', auth);
  app.use('/invite', publicInviteRoutes);
  app.use('/assessments', authenticate, assessments);
  app.use('/attempts', authenticate, attempts);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const root = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = async (path: string, body: unknown, token?: string) => {
    const response = await fetch(root + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  try {
    assert.equal(
      (await post(`/invite/${links[0].token}/join`, { name: stamp, email })).status,
      400,
    );
    assert.equal(await prisma.user.count({ where: { email } }), 0);
    const joined = await post(`/invite/${links[0].token}/join`, {
      name: stamp,
      email: email.toUpperCase(),
      password,
    });
    assert.equal(joined.status, 200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(user.isGuest, true);
    assert.equal(user.guestPasswordSet, true);
    assert.equal(joined.body.user.guest, true);
    assert.equal(await bcrypt.compare(password, user.password), true);
    const started = await post(`/assessments/${exams[0].id}/start`, {}, joined.body.token);
    assert.equal(started.status, 200);
    const sessionsBefore = await prisma.userSession.findMany({ where: { userId: user.id } });
    const attemptBefore = await prisma.assessmentSession.findFirstOrThrow({
      where: { candidateUserId: user.id },
    });
    const blocked = await Promise.all([
      post('/auth/login', { email, password }),
      post('/auth/login', { email, password }),
    ]);
    assert.deepEqual(
      blocked.map((result) => result.status),
      [403, 403],
    );
    assert.deepEqual(
      await prisma.userSession.findMany({ where: { userId: user.id } }),
      sessionsBefore,
    );
    assert.deepEqual(
      await prisma.assessmentSession.findUnique({ where: { id: attemptBefore.id } }),
      attemptBefore,
    );
    assert.equal((await verifyAccessToken(joined.body.token)).id, user.id);
    assert.equal(
      (
        await post(`/invite/${links[1].token}/join`, {
          name: stamp,
          email,
          password: 'Different@123',
        })
      ).status,
      409,
    );
    assert.equal(
      await bcrypt.compare(
        password,
        (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).password,
      ),
      true,
    );
    await post('/auth/logout', {}, joined.body.token);
    const logins = await Promise.all([
      post('/auth/login', { email, password }),
      post('/auth/login', { email, password }),
    ]);
    assert.deepEqual(logins.map((result) => result.status).sort(), [200, 403]);
    const login = logins.find((result) => result.status === 200)!;
    const resumed = await post(`/assessments/${exams[0].id}/start`, {}, login.body.token);
    assert.equal(resumed.body.sessionId, started.body.sessionId);
    assert.equal(resumed.body.startedAt, started.body.startedAt);
    const submitted = await post(`/attempts/${attemptBefore.id}/submit`, {}, login.body.token);
    assert.equal(submitted.status, 200);
    const converted = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(converted.isGuest, false);
    assert.equal(converted.password, user.password);
    assert.equal(await bcrypt.compare(password, converted.password), true);
    const convertedIdentity = await verifyAccessToken(login.body.token);
    assert.equal(convertedIdentity.guest, false);
    assert.equal(convertedIdentity.guestAssessmentId, undefined);
    assert.equal(await prisma.userSession.count({ where: { userId: user.id } }), 1);
    const repeatedSubmit = await post(`/attempts/${attemptBefore.id}/submit`, {}, login.body.token);
    assert.equal(repeatedSubmit.status, 200);
    assert.equal(
      (await post(`/assessments/${exams[0].id}/start`, { retake: true }, login.body.token)).status,
      403,
    );
    assert.equal(
      (await post(`/invite/${links[1].token}/join`, { name: stamp, email }, login.body.token))
        .status,
      200,
    );
    assert.equal(
      (await post(`/assessments/${exams[1].id}/start`, {}, login.body.token)).status,
      200,
    );
    assert.equal(await prisma.userSession.count({ where: { userId: user.id } }), 1);
    await post('/auth/logout', {}, login.body.token);
    const candidateLogin = await post('/auth/login', { email, password });
    assert.equal(candidateLogin.status, 200);
    assert.equal(candidateLogin.body.user.guest, false);
    assert.equal(candidateLogin.body.user.role, 'candidate');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.assessment.deleteMany({ where: { id: { in: exams.map((exam) => exam.id) } } });
    await prisma.user.deleteMany({ where: { email } });
  }
});

test('third-switch submission converts credential guests only and keeps their active login', async () => {
  const previousAsync = process.env.ASYNC_GRADING;
  process.env.ASYNC_GRADING = '0';
  const stamp = randomUUID();
  const passwordHash = await bcrypt.hash('Candidate@123', 10);
  const exam = await prisma.assessment.create({ data: { name: stamp, status: 'published' } });
  const users = await Promise.all(
    [true, false].map((guestPasswordSet, index) =>
      prisma.user.create({
        data: {
          name: `${stamp}-${index}`,
          email: `${stamp}-${index}@test.invalid`,
          password: passwordHash,
          isGuest: true,
          guestPasswordSet,
        },
      }),
    ),
  );
  const app = express();
  app.use(express.json());
  app.use('/attempts', authenticate, attempts);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const root = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    for (const user of users) {
      const link = await prisma.inviteLink.create({
        data: { assessmentId: exam.id, token: randomUUID() },
      });
      await prisma.inviteRedemption.create({ data: { inviteId: link.id, userId: user.id } });
      const login = await createSessionForUser(
        user.id,
        user.email,
        user.name,
        user.role,
        true,
        exam.id,
      );
      assert.ok(!('error' in login));
      const attempt = await prisma.assessmentSession.create({
        data: { assessmentId: exam.id, candidateUserId: user.id, candidateName: user.name },
      });
      // Merely starting a test must not convert the account.
      await prisma.$transaction((tx) => promoteSubmittedGuest(tx, attempt.id));
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).isGuest, true);
      for (let i = 1; i <= 3; i++) {
        const response = await fetch(`${root}/attempts/${attempt.id}/tab-switch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` },
          body: JSON.stringify({ leftAt: new Date().toISOString(), durationMs: 1000 }),
        });
        assert.equal(response.status, 200);
        assert.equal(((await response.json()) as any).autoSubmitted, i === 3);
      }
      const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      assert.equal(updated.isGuest, !user.guestPasswordSet);
      assert.equal(updated.password, passwordHash);
      assert.equal((await verifyAccessToken(login.token)).guest, !user.guestPasswordSet);
      assert.equal(await prisma.userSession.count({ where: { userId: user.id } }), 1);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.assessment.delete({ where: { id: exam.id } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    if (previousAsync === undefined) delete process.env.ASYNC_GRADING;
    else process.env.ASYNC_GRADING = previousAsync;
  }
});

test('legacy guest login validates the stored password, recovers completed accounts, and preserves existing sessions', async () => {
  const stamp = randomUUID();
  const password = 'Candidate@123';
  const passwordHash = await bcrypt.hash(password, 10);
  const exam = await prisma.assessment.create({ data: { name: stamp, status: 'published' } });
  const users = await Promise.all(
    ['completed', 'unfinished', 'invalidated'].map((state) =>
      prisma.user.create({
        data: {
          name: `${stamp}-${state}`,
          email: `${stamp}-${state}@test.invalid`,
          password: passwordHash,
          isGuest: true,
        },
      }),
    ),
  );
  const app = express();
  app.use(express.json());
  app.use('/auth', auth);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const root = `http://127.0.0.1:${(server.address() as any).port}`;
  async function post(path: string, body: unknown, token?: string) {
    const response = await fetch(root + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  }
  try {
    for (const [index, user] of users.entries()) {
      const attempt = await prisma.assessmentSession.create({
        data: {
          assessmentId: exam.id,
          candidateUserId: user.id,
          candidateName: user.name,
          finishedAt: index === 1 ? null : new Date(),
          invalidatedAt: index === 2 ? new Date() : null,
        },
      });
      const wrong = await post('/auth/login', { email: user.email, password: 'WrongPassword@123' });
      assert.equal(wrong.status, 401);
      assert.deepEqual(await prisma.user.findUniqueOrThrow({ where: { id: user.id } }), user);
      assert.equal(await prisma.userSession.count({ where: { userId: user.id } }), 0);
      const existing = await createSessionForUser(
        user.id,
        user.email,
        user.name,
        user.role,
        true,
        exam.id,
      );
      assert.ok(!('error' in existing));
      const before = await prisma.userSession.findMany({ where: { userId: user.id } });
      const blocked = await post('/auth/login', { email: user.email, password });
      assert.equal(blocked.status, 403);
      assert.match(blocked.body.error, /Active session detected/);
      assert.deepEqual(await prisma.userSession.findMany({ where: { userId: user.id } }), before);
      assert.deepEqual(await prisma.user.findUniqueOrThrow({ where: { id: user.id } }), user);
      assert.equal((await verifyAccessToken(existing.token)).guest, true);
      await post('/auth/logout', {}, existing.token);
      const logins = await Promise.all([
        post('/auth/login', { email: ` ${user.email.toUpperCase()} `, password }),
        post('/auth/login', { email: user.email, password }),
      ]);
      assert.deepEqual(logins.map((result) => result.status).sort(), [200, 403]);
      const accepted = logins.find((result) => result.status === 200)!;
      const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      assert.equal(updated.guestPasswordSet, true);
      assert.equal(updated.isGuest, index !== 0);
      assert.equal(updated.password, passwordHash);
      assert.equal(accepted.body.user.guest, index !== 0);
      assert.equal((await verifyAccessToken(accepted.body.token)).guest, index !== 0);
      assert.deepEqual(
        await prisma.assessmentSession.findUnique({ where: { id: attempt.id } }),
        attempt,
      );
      assert.equal(await prisma.userSession.count({ where: { userId: user.id } }), 1);
      if (index === 0) {
        const refreshed = await post('/auth/refresh', { refreshToken: accepted.body.refreshToken });
        assert.equal(refreshed.status, 200);
        assert.equal(refreshed.body.user.guest, false);
      }
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.assessment.delete({ where: { id: exam.id } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
  }
});
