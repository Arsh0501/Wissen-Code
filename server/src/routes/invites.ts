import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import prisma from '../database/prisma';
import { adminOnly } from '../middleware/adminOnly';
import { verifyAccessToken } from '../middleware/auth';
import { createSessionForUser } from './auth';
import { availabilityError } from './attempts';
import { WorkflowError } from '../services/ai/structured-ai';
import bulkAssessmentInvites from './bulk-assessment-invites';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type InviteWithCount = {
  id: number;
  token: string;
  assessmentId: number;
  label: string;
  maxUses: number | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  _count: { redemptions: number };
};

// Why a link can't be used right now, or null when it's valid
function inviteProblem(invite: InviteWithCount): string | null {
  if (invite.revokedAt) return 'This link has been turned off by the organiser.';
  if (invite.expiresAt && invite.expiresAt < new Date()) return 'This link has expired.';
  if (invite.maxUses !== null && invite._count.redemptions >= invite.maxUses)
    return 'This link has reached its limit of participants.';
  return null;
}

function inviteState(invite: InviteWithCount): 'active' | 'revoked' | 'expired' | 'full' {
  if (invite.revokedAt) return 'revoked';
  if (invite.expiresAt && invite.expiresAt < new Date()) return 'expired';
  if (invite.maxUses !== null && invite._count.redemptions >= invite.maxUses) return 'full';
  return 'active';
}

// Admin routes — mounted at /api/invites (behind authenticate)
export const adminInviteRoutes = Router();
adminInviteRoutes.use(adminOnly);
adminInviteRoutes.use(bulkAssessmentInvites);

// GET /api/invites?assessmentId=1 — Links for an assessment, with who joined through each
adminInviteRoutes.get('/', async (req: Request, res: Response) => {
  try {
    const assessmentId = parseInt(String(req.query.assessmentId));
    if (isNaN(assessmentId)) return res.status(400).json({ error: 'assessmentId is required' });

    const invites = await prisma.inviteLink.findMany({
      where: { assessmentId },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { redemptions: true } },
        redemptions: {
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: {
            createdAt: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });

    res.json(
      invites.map(({ redemptions, ...i }) => ({
        ...i,
        uses: i._count.redemptions,
        state: inviteState(i),
        participants: redemptions.map((r) => ({
          name: r.user.name,
          email: r.user.email,
          joinedAt: r.createdAt,
        })),
      })),
    );
  } catch (error) {
    console.error('Error listing invites:', error);
    res.status(500).json({ error: 'Failed to load links' });
  }
});

// POST /api/invites — Create a shareable link
adminInviteRoutes.post('/', async (req: Request, res: Response) => {
  try {
    const assessmentId = Number(req.body.assessmentId);
    const label = typeof req.body.label === 'string' ? req.body.label.trim().slice(0, 100) : '';
    const maxUses =
      req.body.maxUses === null || req.body.maxUses === undefined || req.body.maxUses === ''
        ? null
        : Number(req.body.maxUses);
    const expiresAt = req.body.expiresAt ? new Date(req.body.expiresAt) : null;

    if (!Number.isInteger(assessmentId))
      return res.status(400).json({ error: 'assessmentId is required' });
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100000)) {
      return res.status(400).json({
        error: 'Participant limit must be a whole number from 1 to 100000',
      });
    }
    if (expiresAt && (isNaN(expiresAt.getTime()) || expiresAt <= new Date())) {
      return res.status(400).json({ error: 'Expiry must be a date in the future' });
    }

    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: { id: true },
    });
    if (!assessment) return res.status(404).json({ error: 'Assessment not found' });

    const invite = await prisma.inviteLink.create({
      data: {
        assessmentId,
        label,
        maxUses,
        expiresAt,
        // 18 random bytes → 24 URL-safe characters; unguessable
        token: crypto.randomBytes(18).toString('base64url'),
      },
      include: { _count: { select: { redemptions: true } } },
    });
    res.status(201).json({
      ...invite,
      uses: 0,
      state: inviteState(invite),
      participants: [],
    });
  } catch (error) {
    console.error('Error creating invite:', error);
    res.status(500).json({ error: 'Failed to create link' });
  }
});

// POST /api/invites/:id/revoke — Turn a link off (people already in the test can finish)
adminInviteRoutes.post('/:id/revoke', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id);
    const updated = await prisma.inviteLink.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count === 0) {
      const exists = await prisma.inviteLink.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!exists) return res.status(404).json({ error: 'Link not found' });
    }
    res.json({ revoked: true });
  } catch (error) {
    console.error('Error revoking invite:', error);
    res.status(500).json({ error: 'Failed to turn off link' });
  }
});

// Public routes — mounted at /api/public/invite (no login required)
export const publicInviteRoutes = Router();

async function findInvite(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  return prisma.inviteLink.findUnique({
    where: { token },
    include: {
      _count: { select: { redemptions: true } },
      assessment: {
        select: {
          id: true,
          name: true,
          description: true,
          instructions: true,
          timeLimitMinutes: true,
          passingScore: true,
          status: true,
          startAt: true,
          endAt: true,
          _count: { select: { questions: true } },
        },
      },
    },
  });
}

// GET /api/public/invite/:token — What the link is for, and whether it can be used
publicInviteRoutes.get('/:token', async (req: Request, res: Response) => {
  try {
    const invite = await findInvite(req.params.token);
    if (!invite)
      return res.status(404).json({
        error: 'This link is not valid. Check that you copied the whole link.',
      });

    const a = invite.assessment;
    const problem = inviteProblem(invite) ?? availabilityError(a);
    res.json({
      assessment: {
        name: a.name,
        description: a.description,
        timeLimitMinutes: a.timeLimitMinutes,
        passingScore: a.passingScore,
        questionCount: a._count.questions,
        startAt: a.startAt,
        endAt: a.endAt,
      },
      label: invite.label,
      canJoin: !problem,
      problem,
    });
  } catch (error) {
    console.error('Error reading invite:', error);
    res.status(500).json({ error: 'Failed to load this link' });
  }
});

// POST /api/public/invite/:token/join — Register (or return) as a guest and get a login token
publicInviteRoutes.post('/:token/join', async (req: Request, res: Response) => {
  try {
    const name = typeof req.body.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (name.length < 2 || name.length > 80)
      return res.status(400).json({ error: 'Please enter your full name' });
    if (!EMAIL_RE.test(email) || email.length > 200)
      return res.status(400).json({ error: 'Please enter a valid email address' });

    const invite = await findInvite(req.params.token);
    if (!invite) return res.status(404).json({ error: 'This link is not valid.' });

    const bearer = req.headers.authorization?.replace(/^Bearer /, '');
    let identity;
    try {
      identity = bearer ? await verifyAccessToken(bearer) : null;
    } catch {
      identity = null;
    }
    if (
      invite.recipientEmail &&
      (email !== invite.recipientEmail.toLowerCase() ||
        (identity && identity.email.toLowerCase() !== invite.recipientEmail.toLowerCase()))
    ) {
      return res.status(403).json({
        error: 'This invitation can only be used by the email address it was sent to.',
        code: 'INVITE_EMAIL_MISMATCH',
      });
    }

    let user = await prisma.user.findUnique({ where: { email } });
    if (
      user?.isGuest &&
      !user.guestPasswordSet &&
      typeof req.body.password === 'string' &&
      !identity
    ) {
      return res.status(409).json({
        error:
          'This email already has a guest account. Use Forgot password to set up your login, then sign in.',
        code: 'HAS_ACCOUNT',
      });
    }
    if (
      user &&
      (!user.isGuest || user.guestPasswordSet) &&
      (!identity || identity.id !== user.id || identity.role !== 'candidate')
    ) {
      // A real account must sign in with its password — a link can't be used to act as that account
      return res.status(409).json({
        error: 'This email already has an account. Please sign in with your password instead.',
        code: 'HAS_ACCOUNT',
      });
    }

    const alreadyJoined = user
      ? await prisma.inviteRedemption.findUnique({
          where: { inviteId_userId: { inviteId: invite.id, userId: user.id } },
        })
      : null;

    const problem =
      inviteProblem(alreadyJoined ? { ...invite, maxUses: null } : invite) ??
      availabilityError(invite.assessment);
    if (problem) return res.status(403).json({ error: problem });
    const ownsSession =
      user &&
      identity?.id === user.id &&
      (identity.guestAssessmentId === undefined ||
        identity.guestAssessmentId === invite.assessmentId);
    if (user && ownsSession) {
      if (!alreadyJoined)
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user!.id} FOR UPDATE`;
          if (user!.isGuest)
            await tx.guestAssessmentParticipation.upsert({
              where: {
                userId_assessmentId: { userId: user!.id, assessmentId: invite.assessmentId },
              },
              create: { userId: user!.id, assessmentId: invite.assessmentId },
              update: {},
            });
          await tx.$queryRaw`SELECT id FROM "InviteLink" WHERE id = ${invite.id} FOR UPDATE`;
          const fresh = await tx.inviteLink.findUniqueOrThrow({
            where: { id: invite.id },
            include: { _count: { select: { redemptions: true } } },
          });
          if (inviteProblem(fresh)) throw new Error('Invite is no longer available');
          await tx.inviteRedemption.create({ data: { inviteId: invite.id, userId: user!.id } });
        });
      return res.json({
        token: bearer,
        user: identity,
        assessmentId: invite.assessment.id,
      });
    }

    if (!user) {
      const password = req.body.password;
      if (
        typeof password !== 'string' ||
        password.length < 8 ||
        Buffer.byteLength(password, 'utf8') > 72
      )
        return res.status(400).json({ error: 'Create a password between 8 and 72 characters.' });
      const passwordHash = await bcrypt.hash(password, 10);
      const created = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "InviteLink" WHERE id = ${invite.id} FOR UPDATE`;
        const fresh = await tx.inviteLink.findUniqueOrThrow({
          where: { id: invite.id },
          include: { _count: { select: { redemptions: true } } },
        });
        const unavailable = inviteProblem(fresh);
        if (unavailable) throw new WorkflowError(unavailable, 403);
        const existing = await tx.user.findUnique({ where: { email } });
        if (existing)
          throw new WorkflowError('This email already has an account. Sign in instead.', 409);
        const clash = await tx.user.findFirst({ where: { name }, select: { id: true } });
        const candidate = await tx.user.create({
          data: {
            name: clash ? name + ' (' + email + ')' : name,
            email,
            password: passwordHash,
            role: 'candidate',
            isGuest: true,
            guestPasswordSet: true,
          },
        });
        await tx.inviteRedemption.create({ data: { inviteId: invite.id, userId: candidate.id } });
        await tx.guestAssessmentParticipation.create({
          data: { userId: candidate.id, assessmentId: invite.assessmentId },
        });
        const session = await createSessionForUser(
          candidate.id,
          candidate.email,
          candidate.name,
          candidate.role,
          true,
          invite.assessmentId,
          tx,
        );
        if ('error' in session)
          throw new WorkflowError(session.error ?? 'Could not create session', 403);
        return session;
      });
      return res.json({ ...created, assessmentId: invite.assessmentId });
    }

    if (!user.isGuest)
      return res.status(409).json({
        error: 'This email already has an account. Please sign in with your password instead.',
        code: 'HAS_ACCOUNT',
      });

    const session = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user!.id} FOR UPDATE`;
      const participation = await tx.guestAssessmentParticipation.findUnique({
        where: { userId_assessmentId: { userId: user!.id, assessmentId: invite.assessmentId } },
      });
      const attempt = await tx.assessmentSession.findFirst({
        where: { candidateUserId: user!.id, assessmentId: invite.assessmentId },
      });
      if (participation || attempt)
        throw new WorkflowError(
          'You have already joined this assessment. Use your existing assessment session.',
          409,
        );
      await tx.$queryRaw`SELECT id FROM "InviteLink" WHERE id = ${invite.id} FOR UPDATE`;
      const fresh = await tx.inviteLink.findUniqueOrThrow({
        where: { id: invite.id },
        include: { _count: { select: { redemptions: true } } },
      });
      if (inviteProblem(fresh)) throw new Error('Invite is no longer available');
      await tx.guestAssessmentParticipation.create({
        data: { userId: user!.id, assessmentId: invite.assessmentId },
      });
      await tx.inviteRedemption.create({
        data: { inviteId: invite.id, userId: user!.id },
      });
      const created = await createSessionForUser(
        user!.id,
        user!.email,
        user!.name,
        user!.role,
        true,
        invite.assessmentId,
        tx,
      );
      if ('error' in created)
        throw new WorkflowError(created.error ?? 'Could not create session', 403);
      return created;
    });
    if ('error' in session) return res.status(403).json(session);
    res.json({ ...session, assessmentId: invite.assessment.id });
  } catch (error) {
    if (error instanceof WorkflowError)
      return res.status(error.status).json({ error: error.message });
    if ((error as { code?: string }).code === 'P2002')
      return res
        .status(409)
        .json({ error: 'This email already has an account. Please sign in.', code: 'HAS_ACCOUNT' });
    console.error('Error joining via invite:', error);
    res.status(500).json({ error: 'Failed to join the assessment' });
  }
});
