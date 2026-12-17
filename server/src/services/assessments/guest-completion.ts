import type { Prisma } from '@prisma/client';

/** Called inside the transaction that accepts an assessment submission. */
export async function promoteSubmittedGuest(tx: Prisma.TransactionClient, sessionId: number) {
  const session = await tx.assessmentSession.findFirst({
    where: { id: sessionId, invalidatedAt: null, finishedAt: { not: null } },
    select: { candidateUserId: true },
  });
  if (!session?.candidateUserId) return;
  const promoted = await tx.user.updateMany({
    where: {
      id: session.candidateUserId,
      role: 'candidate',
      isGuest: true,
      guestPasswordSet: true,
    },
    // Preserve the original password hash and all account/assessment records.
    data: { isGuest: false },
  });
  if (promoted.count) {
    await tx.userSession.updateMany({
      where: { userId: session.candidateUserId },
      data: { guestAssessmentId: null },
    });
  }
}
