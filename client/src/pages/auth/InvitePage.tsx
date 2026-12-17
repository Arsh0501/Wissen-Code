import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getPublicInvite, joinInvite, apiError } from '../../services/api';
import type { PublicInvite } from '../../services/api';
import { formatDate } from '../../components/ui';
import ThemeToggle from '../../components/layout/ThemeToggle';
import InviteWelcome from '../../components/assessments/InviteWelcome';
import { TAB_SWITCH_REPORTING_ENABLED } from '../../config/assessment';
import BrandLogo from '../../components/landing/BrandLogo';
import BrandScene from '../../components/auth/BrandScene';
import './LoginPage.css';
import './InvitePage.css';
import {
  Clock,
  FileText,
  Target,
  Calendar,
  ArrowRight,
  AlertTriangle,
  ShieldCheck,
  Link2Off,
  ArrowLeft,
} from 'lucide-react';

// New invitees create credentials; signed-in candidates reuse their existing session.
export default function InvitePage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const { user, signInWithToken } = useAuth();
  const [invite, setInvite] = useState<PublicInvite | null>(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [hasAccount, setHasAccount] = useState(false);
  const [joining, setJoining] = useState(false);
  const [showEntry, setShowEntry] = useState(false);
  const invitedName =
    /^(.+?)\s+<[^<>\s]+@[^<>\s]+>$/.exec(invite?.label?.trim() ?? '')?.[1]?.trim() ?? '';
  const displayName =
    user?.name || (invitedName.length >= 2 && invitedName.length <= 80 ? invitedName : '');
  useEffect(() => {
    setName(displayName);
    if (user) {
      setEmail(user.email);
    }
  }, [user, displayName]);

  useEffect(() => {
    let active = true;
    setInvite(null);
    setLoadError('');
    setShowEntry(false);
    getPublicInvite(token)
      .then((data) => {
        if (active) setInvite(data);
      })
      .catch((err) => {
        if (active) setLoadError(apiError(err, 'This link could not be opened.'));
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!user && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setHasAccount(false);
    setJoining(true);
    try {
      const res = await joinInvite(token, {
        name: displayName || name,
        email,
        ...(!user ? { password } : {}),
      });
      signInWithToken(
        res.user,
        res.token,
        res.refreshToken ??
          (user?.id === res.user.id
            ? (localStorage.getItem('wissen-refresh-token') ?? undefined)
            : undefined),
      );
      navigate(`/exam/${res.assessmentId}`, { replace: true });
    } catch (err: any) {
      setHasAccount(err?.response?.data?.code === 'HAS_ACCOUNT');
      setError(apiError(err, 'Could not start the test. Please try again.'));
      setJoining(false);
    }
  }

  const a = invite?.assessment;

  return (
    <div className="auth-shell login-split invite-auth">
      <ThemeToggle className="fixed top-4 right-4 z-10" />
      <section className="login-brand-panel" aria-label="Wissen Code">
        <Link to="/" className="login-brand-link" aria-label="Wissen Code home">
          <BrandLogo />
        </Link>
        <div className="login-story-copy" aria-hidden="true">
          <p className="brand-eyebrow">MAKE GREAT CONNECTIONS</p>
          <h1>
            Good people.
            <br />
            <span>Great possibilities.</span>
          </h1>
          <p>Assess real skills, meet your next teammate, and make every conversation count.</p>
        </div>
        <BrandScene />
      </section>
      <main className="auth-form-area">
        <div className="w-full animate-fade-in">
          {loadError ? (
            <div className="card text-center py-10">
              <div className="w-14 h-14 rounded-2xl bg-red-500/10 text-red-600 flex items-center justify-center mx-auto mb-4">
                <Link2Off className="w-7 h-7" />
              </div>
              <h1 className="text-lg font-semibold text-white">Link not available</h1>
              <p className="text-sm text-surface-500 mt-2">{loadError}</p>
            </div>
          ) : !invite || !a ? (
            <div className="card text-center py-14">
              <div aria-hidden="true" className="loading-lines">
                <div>
                  <i />
                  <i />
                  <i />
                </div>
              </div>
            </div>
          ) : invite.canJoin && !showEntry ? (
            <InviteWelcome invite={invite} onContinue={() => setShowEntry(true)} />
          ) : (
            <div className="card p-0 overflow-hidden">
              <div className="p-6 border-b border-surface-800">
                {invite.canJoin && (
                  <button
                    type="button"
                    className="btn-ghost mb-4 gap-2 text-sm"
                    onClick={() => setShowEntry(false)}
                    disabled={joining}
                  >
                    <ArrowLeft className="h-4 w-4" /> Back to welcome
                  </button>
                )}
                {invite.canJoin && (
                  <h1 className="mb-3 text-3xl font-semibold tracking-tight text-surface-100 break-words">
                    {displayName
                      ? `Welcome, ${displayName.split(/\s+/)[0]}.`
                      : 'Welcome to your assessment.'}
                  </h1>
                )}
                <p className="text-[11px] font-semibold text-primary-600 uppercase tracking-wider">
                  You&apos;ve been invited to a coding assessment
                </p>
                <h2 className="font-semibold text-surface-100 mt-2">{a.name}</h2>
                {a.description && <p className="text-sm text-surface-500 mt-2">{a.description}</p>}
                <div className="grid grid-cols-3 gap-2 mt-5">
                  {[
                    {
                      icon: Clock,
                      label: 'Time',
                      value: `${a.timeLimitMinutes} min`,
                    },
                    {
                      icon: FileText,
                      label: 'Questions',
                      value: String(a.questionCount),
                    },
                    {
                      icon: Target,
                      label: 'Pass mark',
                      value: `${a.passingScore}%`,
                    },
                  ].map(({ icon: Icon, label, value }) => (
                    <div
                      key={label}
                      className="rounded-lg bg-surface-950 ring-1 ring-surface-800 px-3 py-2.5"
                    >
                      <div className="flex items-center gap-1 text-[10px] font-medium text-surface-500 uppercase tracking-wider">
                        <Icon className="w-3 h-3" /> {label}
                      </div>
                      <div className="text-sm font-semibold text-white mt-0.5 tabular-nums">
                        {value}
                      </div>
                    </div>
                  ))}
                </div>
                {a.endAt && (
                  <p className="flex items-center gap-1.5 text-xs text-surface-500 mt-3">
                    <Calendar className="w-3.5 h-3.5" /> Available until {formatDate(a.endAt)}
                  </p>
                )}
              </div>

              {invite.canJoin ? (
                <form onSubmit={handleJoin} className="p-6 space-y-4">
                  {user && (
                    <p className="text-xs text-surface-500 rounded-lg bg-surface-950 ring-1 ring-surface-800 px-3 py-2">
                      You&apos;re currently signed in as{' '}
                      <b className="text-surface-300">{user.name}</b>.
                    </p>
                  )}
                  {!displayName && (
                    <div>
                      <label className="label" htmlFor="inv-name">
                        Full name
                      </label>
                      <input
                        id="inv-name"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        className="input"
                        autoComplete="name"
                        required
                        minLength={2}
                        maxLength={80}
                        autoFocus
                      />
                    </div>
                  )}
                  <div>
                    <label className="label" htmlFor="inv-email">
                      Email
                    </label>
                    <input
                      id="inv-email"
                      autoFocus={!!displayName}
                      readOnly={!!user}
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="input"
                      autoComplete="email"
                      required
                      maxLength={200}
                    />
                    <p className="text-xs text-surface-500 mt-1">
                      Use your invited email. Already have credentials? Sign in to continue.
                    </p>
                  </div>
                  {!user && (
                    <div className="rounded-xl border border-surface-700 p-4 space-y-4">
                      <h2 className="text-sm font-semibold text-surface-100">Create your login</h2>
                      <label className="label block" htmlFor="inv-password">
                        Password
                        <input
                          id="inv-password"
                          type="password"
                          className="input mt-2"
                          autoComplete="new-password"
                          required
                          minLength={8}
                          maxLength={72}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </label>
                      <label className="label block" htmlFor="inv-confirm-password">
                        Confirm password
                        <input
                          id="inv-confirm-password"
                          type="password"
                          className="input mt-2"
                          autoComplete="new-password"
                          required
                          minLength={8}
                          maxLength={72}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                        />
                      </label>
                      <p className="text-xs text-surface-500">
                        Use 8–72 characters. Keep this password to sign in again.
                      </p>
                      <button
                        type="button"
                        className="text-sm font-semibold text-primary-600 hover:underline"
                        onClick={() =>
                          navigate(`/login?next=${encodeURIComponent(`/invite/${token}`)}`)
                        }
                      >
                        Already have an account? Sign in
                      </button>
                    </div>
                  )}
                  {error && (
                    <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-sm text-red-700">
                      {error}
                      {hasAccount && (
                        <button
                          type="button"
                          onClick={() =>
                            navigate(`/login?next=${encodeURIComponent(`/invite/${token}`)}`)
                          }
                          className="block mt-1 font-semibold underline"
                        >
                          Go to sign in
                        </button>
                      )}
                    </div>
                  )}

                  <div className="rounded-lg bg-surface-950 ring-1 ring-surface-800 p-3 text-xs text-surface-400 flex gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      The timer starts only when you click{' '}
                      <b className="text-surface-200">Start Assessment</b> on the next screen.
                      {TAB_SWITCH_REPORTING_ENABLED &&
                        ' During the test, leaving the tab 3 times submits it automatically.'}
                    </span>
                  </div>

                  <button type="submit" disabled={joining} className="btn-primary w-full py-2.5">
                    {joining ? (
                      'Opening test...'
                    ) : (
                      <>
                        Continue to test <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </form>
              ) : (
                <div className="p-6">
                  <div className="p-4 rounded-lg bg-amber-500/10 border border-amber-500/25 text-sm text-amber-800 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{invite.problem}</span>
                  </div>
                  <p className="text-xs text-surface-500 mt-3">
                    If you think this is a mistake, contact the person who sent you the link.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
