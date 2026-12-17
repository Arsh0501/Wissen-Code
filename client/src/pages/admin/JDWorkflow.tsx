import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Plus, RefreshCw, Trash2 } from 'lucide-react';
import api, { apiError } from '../../services/api';
import type { Question, AssessmentInput } from '../../types';
import { languages, propose, type Mode, type Slot, type Format } from './jdPlan';

type Item = Slot & {
  status: string;
  bankTitle?: string;
  error?: string;
  review?: string;
  attempts: number;
  content?: {
    title: string;
    statement: string;
    options?: string[];
    answerIndex?: number;
    explanation?: string;
    starter?: string;
    solution?: string;
    tests?: { input: string; expectedOutput: string; isSample: boolean }[];
  };
};
type Input = {
  role: string;
  minutes: number;
  skills: string[];
  language: number;
  mode: Mode;
  items: Slot[];
};
type Summary = { id: string; status: string; input: Input; updatedAt: string };
type Job = Summary & { output: { items: Item[]; assessmentId?: number }; error?: string };
const url = '/jd-plans';
const formats: Record<Format, string> = {
  mcq: 'MCQ',
  coding: 'Coding',
  debugging: 'Debugging',
  sql: 'SQL',
};
const levels = ['easy', 'medium', 'hard'] as const;
const active = (s?: string) => s === 'queued' || s === 'running';
const statusText: Record<string, string> = {
  pending: 'Waiting',
  generating: 'Writing question',
  checking: 'Checking answer',
  failed: 'Needs attention',
  ready: 'Ready',
};
export default function JDWorkflow({
  bank,
  form,
  role,
  skills,
  minutes,
  busy,
  experience = '',
  domain = '',
  onReview,
}: {
  bank: Question[];
  form: AssessmentInput;
  role: string;
  skills: string;
  minutes: number;
  busy: boolean;
  experience?: string;
  domain?: string;
  onReview: (active: boolean) => void;
}) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('hybrid');
  const [level, setLevel] = useState<Question['difficulty']>('medium');
  const [lang, setLang] = useState(0);
  const [draft, setDraft] = useState<Slot[]>();
  const [job, setJob] = useState<Job>();
  useEffect(() => {
    onReview(!!job);
    return () => onReview(false);
  }, [!!job, onReview]);
  const [recent, setRecent] = useState<Summary[]>([]);
  const [share, setShare] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const names = [
    ...new Set(
      skills
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const language = lang || names.map((n) => languages[n]).find(Number.isInteger) || 71;
  const input = job?.input ?? { role, skills: names, mode, language, minutes, experience, domain };
  const rows = job?.output.items ?? draft ?? propose(bank, skills, minutes, mode, language, level);
  const used = rows.reduce((sum, i) => sum + i.minutes, 0);
  const missing = input.skills.filter((s) => !rows.some((i) => i.skill === s && !i.compatible));
  const reused = rows.filter((i) => i.bankId).length;
  const ready = job?.output.items.filter((i) => i.status === 'ready').length ?? 0;
  const running = active(job?.status);
  const valid =
    role.trim() &&
    names.length > 0 &&
    names.length <= 30 &&
    minutes >= 1 &&
    minutes <= 600 &&
    Number.isInteger(minutes) &&
    used <= minutes &&
    rows.length &&
    rows.every((i) => Number.isInteger(i.minutes) && i.minutes > 0 && i.skill.trim());
  useEffect(() => {
    setDraft(undefined);
  }, [skills, minutes, mode, level, lang, bank]);
  useEffect(() => {
    if (job) return;
    let current = true;
    api
      .get<Summary[]>(url)
      .then((r) => {
        if (current) setRecent(r.data);
      })
      .catch(() => {
        if (current) setError('Unable to load recent plans.');
      });
    return () => {
      current = false;
    };
  }, [job?.id]);
  useEffect(() => {
    if (!running || !job) return;
    const id = job.id;
    let stopped = false;
    let timer: number;
    async function poll() {
      try {
        const { data } = await api.get<Job>(url + '/' + id);
        if (!stopped) {
          setJob(data);
          setError('');
        }
      } catch {
        if (!stopped) setError('Progress unavailable. Retrying...');
      }
      if (!stopped) timer = window.setTimeout(poll, 3000);
    }
    timer = window.setTimeout(poll, 1500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [job?.id, running]);
  async function act(fn: () => Promise<void>) {
    setError('');
    setSaving(true);
    try {
      await fn();
    } catch (e) {
      setError(apiError(e, 'Could not update assessment plan.'));
    } finally {
      setSaving(false);
    }
  }
  async function resume(id: string) {
    setJob((await api.get<Job>(url + '/' + id)).data);
  }
  function update(index: number, patch: Partial<Slot>) {
    setDraft(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }
  const disabled = busy || saving;
  return (
    <div className="space-y-4 border-t border-surface-800 pt-4">
      {!job && recent.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-primary-300">
            Resume a saved plan ({recent.length})
          </summary>
          {recent.map((j) => (
            <button
              key={j.id}
              disabled={disabled}
              type="button"
              className="btn-ghost w-full justify-between"
              onClick={() => act(() => resume(j.id))}
            >
              {j.input.role} &middot; {j.status} &middot; {new Date(j.updatedAt).toLocaleString()}
            </button>
          ))}
        </details>
      )}
      {!job && (
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="label">
            Question source
            <select
              className="input mt-1"
              value={mode}
              onChange={(e) => setMode(e.target.value as Mode)}
            >
              <option value="hybrid">Hybrid</option>
              <option value="bank">Question bank only</option>
              <option value="ai">AI generated only</option>
            </select>
          </label>
          <label className="label">
            New question difficulty
            <select
              className="input mt-1"
              value={level}
              onChange={(e) => setLevel(e.target.value as typeof level)}
            >
              {levels.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </label>
          <label className="label">
            Starter language
            <select className="input mt-1" value={lang} onChange={(e) => setLang(+e.target.value)}>
              <option value={0}>
                Auto ({Object.keys(languages).find((n) => languages[n] === language)})
              </option>
              {Object.entries(languages).map(([n, v]) => (
                <option key={n} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {(job || names.length > 0) && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">
              {job ? input.role + ' / ' + job.status : 'Assessment plan'}
            </h3>
            <span className={used > input.minutes ? 'text-amber-300' : 'text-sm text-surface-300'}>
              {used} / {input.minutes} min &middot; {reused} bank &middot; {rows.length - reused} AI
            </span>
          </div>
          <p className="text-xs text-surface-400">
            One mark per planned minute. Language support alone does not count as skill coverage.
          </p>
          {missing.length > 0 && (
            <p className="text-sm text-amber-300">
              Outside this plan &middot; {missing.join(', ')}
            </p>
          )}
          {job && (
            <div className="space-y-2">
              <progress className="w-full h-2 accent-primary-500" value={ready} max={rows.length} />
              <p className="text-sm">
                {ready} of {rows.length} ready &middot;{' '}
                {job.output.items.filter((i) => i.status === 'failed').length} failed
              </p>
              {job.error && <p className="text-amber-300">{job.error}</p>}
            </div>
          )}
          {!rows.length && (
            <p className="text-sm text-amber-300">
              No questions fit this selection. Check the duration or choose Hybrid to generate
              missing questions.
            </p>
          )}
          <div className="divide-y divide-surface-800">
            {rows.map((row, i) => {
              const result = job?.output.items[i];
              const c = result?.content;
              const found = bank.find((q) => q.id === row.bankId);
              const title = result?.bankTitle || found?.title || c?.title;
              return (
                <div key={i} className="py-3 space-y-2 text-sm">
                  <div className="flex items-center flex-wrap gap-2">
                    <span className="text-surface-400">{i + 1}.</span>
                    <span className={row.bankId ? 'text-emerald-400' : 'text-primary-300'}>
                      {row.bankId ? 'Bank' : 'AI'}
                    </span>
                    {job || row.bankId ? (
                      <span className="flex-1 min-w-40 break-words">
                        {title ?? formats[row.type]} &middot; {row.skill}
                        {row.compatible ? ' (language support)' : ''} &middot; {row.difficulty}
                      </span>
                    ) : (
                      <>
                        <select
                          aria-label={'Format ' + (i + 1)}
                          className="input w-auto"
                          value={row.type}
                          onChange={(e) => update(i, { type: e.target.value as Format })}
                        >
                          {Object.entries(formats).map(([f, label]) => (
                            <option key={f} value={f}>
                              {label}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={'Skill ' + (i + 1)}
                          className="input w-auto max-w-full"
                          value={row.skill}
                          onChange={(e) => update(i, { skill: e.target.value })}
                        >
                          {names.map((n) => (
                            <option key={n}>{n}</option>
                          ))}
                        </select>
                        <select
                          aria-label={'Difficulty ' + (i + 1)}
                          className="input w-auto"
                          value={row.difficulty}
                          onChange={(e) =>
                            update(i, { difficulty: e.target.value as typeof level })
                          }
                        >
                          {levels.map((l) => (
                            <option key={l}>{l}</option>
                          ))}
                        </select>
                      </>
                    )}
                    {!job ? (
                      <>
                        <input
                          className="input w-24"
                          aria-label={'Minutes ' + (i + 1)}
                          type="number"
                          min={1}
                          max={600}
                          value={row.minutes}
                          onChange={(e) => update(i, { minutes: +e.target.value })}
                        />{' '}
                        min
                        <button
                          type="button"
                          className="btn-ghost"
                          aria-label={'Remove question ' + (i + 1)}
                          onClick={() => setDraft(rows.filter((_, idx) => idx !== i))}
                        >
                          <Trash2 size={16} />
                        </button>
                      </>
                    ) : (
                      <span>{row.minutes} min</span>
                    )}
                    {result && (
                      <span
                        className={
                          result.status === 'failed' ? 'text-amber-300' : 'text-surface-400'
                        }
                      >
                        {statusText[result.status]}
                        {result.attempts > 1 ? ' / repair ' + (result.attempts - 1) : ''}
                      </span>
                    )}
                    {result &&
                      !row.bankId &&
                      !running &&
                      job &&
                      ['failed', 'completed'].includes(job.status) && (
                        <button
                          type="button"
                          disabled={disabled}
                          className="btn-outline"
                          onClick={() =>
                            act(async () => {
                              await api.post(url + '/' + job.id + '/retry', { index: i });
                              await resume(job.id);
                            })
                          }
                        >
                          <RefreshCw size={14} />
                          {result.status === 'failed' && c
                            ? 'Retry verification'
                            : c
                              ? 'Regenerate'
                              : 'Retry'}
                        </button>
                      )}
                  </div>
                  {job?.status === 'failed' && result?.status === 'failed' && rows.length > 1 && (
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={disabled}
                      onClick={() =>
                        act(async () => {
                          await api.post(url + '/' + job.id + '/remove', { index: i });
                          await resume(job.id);
                        })
                      }
                    >
                      Remove failed question
                    </button>
                  )}
                  {result?.error && <p className="text-amber-300 break-words">{result.error}</p>}
                  {(c || found) && (
                    <details className="text-sm ml-5">
                      <summary className="cursor-pointer text-primary-300">
                        {c ? 'Review question and checks' : 'Preview bank question'}
                      </summary>
                      <div className="space-y-2 p-3 whitespace-pre-wrap break-words text-surface-300">
                        <p>{c?.statement ?? found?.statement}</p>
                        {c?.options?.map((o, j) => (
                          <p key={j}>
                            {c.answerIndex === j ? 'Correct - ' : ''}
                            {o}
                          </p>
                        ))}
                        {c?.explanation && <p>{c.explanation}</p>}
                        {c?.tests && (
                          <>
                            <p>
                              {result?.status === 'ready'
                                ? 'Live verification passed'
                                : 'Verification pending'}{' '}
                              &middot; {c.tests.length} tests
                            </p>
                            <pre className="overflow-auto">
                              Starter{'\n'}
                              {c.starter}
                            </pre>
                            <pre className="overflow-auto">
                              Reference{'\n'}
                              {c.solution}
                            </pre>
                            {c.tests.map((t, j) => (
                              <pre className="overflow-auto" key={j}>
                                {t.isSample ? 'Sample' : 'Hidden'}
                                {'\n'}
                                {t.input}
                                {'\nExpected\n'}
                                {t.expectedOutput}
                              </pre>
                            ))}
                          </>
                        )}
                        {result?.review && <p>AI review &middot; {result.review}</p>}
                      </div>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
          {!job ? (
            <div className="flex flex-wrap gap-2">
              {mode !== 'bank' && rows.length < 30 && (
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() =>
                    setDraft([
                      ...rows,
                      { type: 'mcq', skill: names[0], minutes: 2, difficulty: level },
                    ])
                  }
                >
                  <Plus size={16} />
                  Add AI question
                </button>
              )}
              {mode !== 'bank' && rows.length > reused && (
                <button
                  type="button"
                  className="btn-outline"
                  disabled={disabled || !valid}
                  onClick={() =>
                    act(async () => {
                      const { data } = await api.post<{ items: Slot[] }>(url + '/blueprint', {
                        ...input,
                        items: rows,
                      });
                      setDraft(data.items);
                    })
                  }
                >
                  Rebalance with AI
                </button>
              )}
              {draft && (
                <button type="button" className="btn-ghost" onClick={() => setDraft(undefined)}>
                  Reset plan
                </button>
              )}
              <button
                type="button"
                className="btn-primary ml-auto"
                disabled={disabled || !valid}
                onClick={() =>
                  act(async () => {
                    setJob((await api.post<Job>(url, { ...input, items: rows })).data);
                  })
                }
              >
                {saving
                  ? 'Starting...'
                  : rows.length > reused
                    ? 'Generate and verify'
                    : 'Review plan'}{' '}
                <ArrowRight size={15} />
              </button>
            </div>
          ) : (
            <>
              {running && (
                <p className="text-xs text-surface-400">
                  Generation continues in the background. Reopen this planner to resume.
                </p>
              )}
              {job.status === 'completed' && rows.length > reused && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={share}
                    onChange={(e) => setShare(e.target.checked)}
                  />
                  Also save approved AI questions to the shared bank
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-outline"
                  disabled={disabled}
                  onClick={() => {
                    setShare(false);
                    setJob(undefined);
                  }}
                >
                  {running ? 'Continue in background' : 'Back to planner'}
                </button>
                {running && (
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={disabled}
                    onClick={() =>
                      act(async () => {
                        await api.post(url + '/' + job.id + '/cancel');
                        setJob(undefined);
                      })
                    }
                  >
                    Cancel generation
                  </button>
                )}
                {job.status === 'completed' && (
                  <button
                    type="button"
                    className="btn-primary ml-auto"
                    disabled={disabled}
                    onClick={() =>
                      act(async () => {
                        const { data } = await api.post(url + '/' + job.id + '/approve', {
                          share,
                          instructions: form.instructions,
                          description: form.description,
                          recordReplay: !!form.recordReplay,
                        });
                        navigate('/admin/assessments/' + data.id + '/edit');
                      })
                    }
                  >
                    Approve and create draft
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
      {error && (
        <p className="text-amber-300" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
