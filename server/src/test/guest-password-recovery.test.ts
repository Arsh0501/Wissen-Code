import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import prisma from '../database/prisma';
import auth, { createSessionForUser } from '../routes/auth';
import accountRoutes from '../routes/auth/account';
import { publicInviteRoutes } from '../routes/invites';
import { tokenHash } from '../platform/mail/communication';
import { verifyAccessToken } from '../middleware/auth';

test('verified password recovery restores legacy guest login and preserves assessment history', async () => {
  const exam = await prisma.assessment.create({
    data: { name: randomUUID(), status: 'published' },
  });
  const users = await Promise.all(
    [true, false].map(() =>
      prisma.user.create({
        data: {
          name: randomUUID(),
          email: `${randomUUID()}@test.invalid`,
          password: 'legacy-unknown-password',
          isGuest: true,
        },
      }),
    ),
  );
  const app = express();
  app.use(express.json());
  app.use('/auth', auth);
  app.use('/auth', accountRoutes);
  app.use('/invite', publicInviteRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const root = `http://127.0.0.1:${(server.address() as any).port}`;
  async function post(path: string, body: unknown) {
    const res = await fetch(root + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }
  try {
    for (const [index, user] of users.entries()) {
      const attempt = await prisma.assessmentSession.create({
        data: {
          assessmentId: exam.id,
          candidateUserId: user.id,
          candidateName: user.name,
          finishedAt: index === 0 ? new Date() : null,
        },
      });
      const link = await prisma.inviteLink.create({
        data: {
          assessmentId: exam.id,
          token: randomUUID(),
          recipientEmail: user.email,
        },
      });
      const ignoredPassword = await post(`/invite/${link.token}/join`, {
        name: user.name,
        email: user.email,
        password: 'Candidate@123',
      });
      assert.equal(ignoredPassword.status, 409);
      assert.equal(ignoredPassword.body.code, 'HAS_ACCOUNT');
      assert.match(ignoredPassword.body.error, /Forgot password/);
      assert.deepEqual(await prisma.user.findUniqueOrThrow({ where: { id: user.id } }), user);

      const active = await createSessionForUser(
        user.id,
        user.email,
        user.name,
        user.role,
        true,
        exam.id,
      );
      assert.ok(!('error' in active));
      const raw = randomBytes(32).toString('hex');
      await prisma.accountToken.create({
        data: {
          userId: user.id,
          purpose: 'reset',
          tokenHash: tokenHash(raw),
          expiresAt: new Date(Date.now() + 60000),
        },
      });
      const invalid = await post('/auth/reset-password', {
        token: '0'.repeat(64),
        password: 'Candidate@123',
      });
      assert.equal(invalid.status, 400);
      assert.equal(
        (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).guestPasswordSet,
        false,
      );
      const requests = await Promise.all(
        [1, 2].map(() => post('/auth/reset-password', { token: raw, password: 'Candidate@123' })),
      );
      assert.deepEqual(requests.map((res) => res.status).sort(), [200, 400]);
      const recovered = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      assert.equal(recovered.guestPasswordSet, true);
      assert.equal(recovered.isGuest, index !== 0);
      assert.equal(await bcrypt.compare('Candidate@123', recovered.password), true);
      assert.deepEqual(
        await prisma.assessmentSession.findUnique({ where: { id: attempt.id } }),
        attempt,
      );
      await assert.rejects(() => verifyAccessToken(active.token));
      const login = await post('/auth/login', { email: user.email, password: 'Candidate@123' });
      assert.equal(login.status, 200);
      assert.equal(login.body.user.guest, index !== 0);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.assessment.delete({ where: { id: exam.id } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
  }
});
