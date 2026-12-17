import { ArrowRight } from 'lucide-react';
import type { PublicInvite } from '../../services/api';

export default function InviteWelcome({
  invite,
  onContinue,
}: {
  invite: PublicInvite;
  onContinue: () => void;
}) {
  // Bulk invitations use "Name <email>". Other labels are assessment/link labels, not names.
  const recipientName = /^(.+?)\s+<[^<>\s]+@[^<>\s]+>$/
    .exec(invite.label?.trim() ?? '')?.[1]
    ?.trim();
  return (
    <section aria-label="Assessment welcome" className="invite-welcome w-full">
      <div className="relative -top-8 min-w-0">
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-surface-100 break-words">
          {recipientName ? `Welcome, ${recipientName}.` : 'Welcome to your assessment.'}
        </h1>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-surface-400">
          Thank you for showing interest in this role.
        </p>
      </div>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mt-8">
        <p className="text-xs text-surface-400">Continuing won’t start the assessment timer.</p>
        <button
          type="button"
          className="btn-primary w-full sm:w-auto shrink-0"
          onClick={onContinue}
        >
          Continue <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </section>
  );
}
