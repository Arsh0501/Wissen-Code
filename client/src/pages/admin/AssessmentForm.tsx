import { useIndicator, useFirstRows } from '../../components/ui/motion';
import JDPlanner from './JDPlanner';
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, Link, useLocation } from 'react-router-dom';
import StringListInput from '../../components/forms/StringListInput';
import AdminLayout from '../../components/layout/AdminLayout';
import {
  Spinner,
  AvailabilityBadge,
  parseJsonArray,
  toLocalInputValue,
  formatDate,
} from '../../components/ui';
import {
  getAssessment,
  getQuestions,
  createAssessment,
  updateAssessment,
  importAssessmentQuestionFiles,
  apiError,
} from '../../services/api';
import type {
  AssessmentInput,
  AssessmentStatus,
  Question,
  UploadedAssessmentQuestion,
} from '../../types';
import {
  FileText,
  ListChecks,
  Settings2,
  Eye,
  Search,
  Plus,
  X,
  ArrowUp,
  ArrowDown,
  Save,
  Rocket,
  AlertTriangle,
  Clock,
  Target,
  Calendar,
  Shuffle,
  Code2,
  BarChart3,
  Check,
} from 'lucide-react';

const LANGUAGES = [
  { id: 71, name: 'Python' },
  { id: 62, name: 'Java' },
  { id: 54, name: 'C++' },
  { id: 63, name: 'JavaScript' },
];

const DEFAULT_MARKS: Record<string, number> = {
  easy: 10,
  medium: 20,
  hard: 30,
};

const STEPS = [
  { key: 'details', label: 'Basic Details', icon: FileText },
  { key: 'questions', label: 'Select Questions', icon: ListChecks },
  { key: 'config', label: 'Configure Assessment', icon: Settings2 },
  { key: 'review', label: 'Review', icon: Eye },
  { key: 'publish', label: 'Publish', icon: Rocket },
] as const;
type StepKey = (typeof STEPS)[number]['key'];

const EMPTY_FORM: AssessmentInput = {
  name: '',
  description: '',
  instructions: `- Read every question carefully before you start coding.
- Use **Run code** to test against sample cases; hidden test cases are used for final grading.
- Your work is auto-saved. The test is submitted automatically when the timer reaches zero.`,
  timeLimitMinutes: 60,
  passingScore: 60,
  status: 'draft',
  startAt: null,
  endAt: null,
  shuffleQuestions: false,
  allowedLanguages: [],
  showResults: true,
  questions: [],
  questionCount: 4,
  difficulty: 'mixed',
  questionTypes: ['coding'],
  topics: [],
  requiredSkills: [],
  allowedEmails: [],
  allowedDomains: [],
  maxAttempts: 1,
};

function validate(form: AssessmentInput, publishing: boolean): Partial<Record<StepKey, string[]>> {
  const errors: Partial<Record<StepKey, string[]>> = {};
  const add = (step: StepKey, msg: string) => (errors[step] = [...(errors[step] || []), msg]);

  if (publishing && form.questionCount !== form.questions.length)
    add('questions', 'Select exactly the configured question count.');
  if (!form.name.trim()) add('details', 'Give the assessment a name.');
  if (publishing && form.questions.length === 0)
    add('questions', 'Add at least one question before publishing.');
  if (form.questions.some((q) => !Number.isInteger(q.marks) || q.marks < 1 || q.marks > 1000)) {
    add('questions', 'Marks must be whole numbers between 1 and 1000.');
  }
  if (
    !Number.isInteger(form.timeLimitMinutes) ||
    form.timeLimitMinutes < 1 ||
    form.timeLimitMinutes > 600
  ) {
    add('config', 'Time limit must be between 1 and 600 minutes.');
  }
  if (!Number.isFinite(form.passingScore) || form.passingScore < 0 || form.passingScore > 100) {
    add('config', 'Passing score must be between 0 and 100%.');
  }
  if (form.startAt && form.endAt && new Date(form.endAt) <= new Date(form.startAt)) {
    add('config', 'The closing time must be after the opening time.');
  }
  if (publishing && form.endAt && new Date(form.endAt) < new Date()) {
    add('config', 'The closing time is in the past — candidates would not be able to start.');
  }
  return errors;
}

function Toggle({
  checked,
  onChange,
  label,
  hint,
  icon: Icon,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <label className="flex items-start gap-3 p-4 rounded-lg bg-surface-800/50 border border-surface-700 cursor-pointer hover:border-surface-600">
      <Icon className="w-5 h-5 text-primary-600 mt-0.5 shrink-0" />
      <div className="flex-1">
        <p className="text-sm font-medium text-surface-100">{label}</p>
        <p className="text-xs text-surface-500 mt-0.5">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${checked ? 'bg-primary-600' : 'bg-surface-600'}`}
      >
        <span
          className={`absolute top-1 left-1 w-4 h-4 rounded-full bg-on-accent transition-transform ${checked ? 'translate-x-4' : ''}`}
        />
      </button>
    </label>
  );
}

export default function AssessmentForm() {
  const rail = useIndicator<HTMLDivElement>();
  const rows = useFirstRows();
  const { id } = useParams();
  const editId = id ? parseInt(id) : null;
  const navigate = useNavigate();
  const location = useLocation();

  const [form, setForm] = useState<AssessmentInput>(EMPTY_FORM);
  const [attached, setAttached] = useState<Question[]>([]);
  const [bank, setBank] = useState<Question[]>([]);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState<StepKey>('details');
  const [saving, setSaving] = useState(false);
  const [generatedId, setGeneratedId] = useState<number | null>(editId);
  const [serverError, setServerError] = useState('');
  // Validation errors are shown only after a save attempt, for the status being saved
  const [attempted, setAttempted] = useState<AssessmentStatus | null>(null);
  const [sourceTab, setSourceTab] = useState<'bank' | 'upload'>('bank');
  const [uploadedPool, setUploadedPool] = useState<UploadedAssessmentQuestion[]>([]);
  const [importingFiles, setImportingFiles] = useState(false);
  const [importError, setImportError] = useState('');
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [importSummary, setImportSummary] = useState('');
  const [candidateCount, setCandidateCount] = useState(0);
  const [originalStatus, setOriginalStatus] = useState<AssessmentStatus>('draft');

  // Question picker filters
  const [search, setSearch] = useState('');
  const [difficulty, setDifficulty] = useState('');
  const [tag, setTag] = useState('');
  const [bankQuestionType, setBankQuestionType] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const questions = await getQuestions();
        setBank(questions);
        if (!editId && Array.isArray(location.state?.questionIds)) {
          const selected: number[] = location.state.questionIds.filter(
            (qid: unknown): qid is number =>
              typeof qid === 'number' && questions.some((q) => q.id === qid),
          );
          const unique = [...new Set(selected)];
          setForm((f) => ({
            ...f,
            questions: unique.map((questionId) => ({
              questionId,
              marks:
                questions.find((q) => q.id === questionId)?.questionType === 'mcq'
                  ? 1
                  : DEFAULT_MARKS[questions.find((q) => q.id === questionId)!.difficulty],
            })),
            questionCount: Math.max(1, unique.length),
          }));
        }

        if (editId) {
          const a = await getAssessment(editId);
          setAttached(a.questions.map((aq) => aq.question));
          setOriginalStatus(a.status);
          setCandidateCount(a.stats?.candidatesStarted ?? 0);
          setForm({
            questionCount: a.questionCount ?? a.questions.length,
            difficulty: a.difficulty ?? 'mixed',
            questionTypes: parseJsonArray<string>(a.questionTypes || '["coding"]').filter((type) =>
              ['coding', 'mcq', 'debugging', 'sql', 'written', 'project'].includes(type),
            ),
            topics: [],
            requiredSkills: parseJsonArray<string>(a.requiredSkills || '[]'),
            allowedEmails: parseJsonArray<string>(a.allowedEmails || '[]'),
            allowedDomains: [],
            maxAttempts: a.maxAttempts ?? 1,
            name: a.name,
            description: a.description,
            instructions: a.instructions,
            timeLimitMinutes: a.timeLimitMinutes,
            passingScore: a.passingScore,
            status: a.status,
            startAt: a.startAt,
            endAt: a.endAt,
            recordReplay: a.recordReplay,
            shuffleQuestions: a.shuffleQuestions,
            allowedLanguages: parseJsonArray<number>(a.allowedLanguages),
            showResults: a.showResults,
            questions: a.questions.map((aq) => ({
              questionId: aq.questionId,
              marks: aq.marks,
            })),
          });
        }
      } catch (err) {
        setServerError(apiError(err, 'Failed to load'));
      } finally {
        setLoading(false);
      }
    })();
  }, [editId]);

  const set = <K extends keyof AssessmentInput>(key: K, value: AssessmentInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const byId = useMemo(
    () => new Map([...attached, ...bank].map((q) => [q.id, q])),
    [bank, attached],
  );
  const allTags = useMemo(
    () => Array.from(new Set(bank.flatMap((q) => parseJsonArray(q.tags)))).sort(),
    [bank],
  );
  const selectedIds = new Set(form.questions.map((q) => q.questionId));
  const available = bank.filter(
    (q) =>
      !selectedIds.has(q.id) &&
      (!search || q.title.toLowerCase().includes(search.toLowerCase())) &&
      (!difficulty || q.difficulty === difficulty) &&
      (!bankQuestionType || (q.questionType || 'coding') === bankQuestionType) &&
      (!tag || parseJsonArray(q.tags).includes(tag)),
  );
  const uploadedById = new Map(uploadedPool.map((u) => [u.tempId, u]));
  const toDisplayQuestion = (u: UploadedAssessmentQuestion): Question => ({
    id: u.tempId,
    title: u.title,
    statement: u.statement,
    questionType: u.questionType,
    difficulty: u.difficulty,
    tags: JSON.stringify(u.tags),
    timeLimit: u.timeLimit,
    memoryLimit: u.memoryLimit,
    createdAt: '',
    updatedAt: '',
    _count: { testCases: u.testCases.length, starterCodes: u.starterCodes.length },
  });
  const totalMarks = form.questions.reduce((a, q) => a + (q.marks || 0), 0);
  const selectedQuestions = form.questions.map((q) => ({
    ...q,
    question:
      byId.get(q.questionId) ??
      (uploadedById.has(q.questionId)
        ? toDisplayQuestion(uploadedById.get(q.questionId)!)
        : undefined),
  }));

  function withUploadedQuestions(payload: AssessmentInput): AssessmentInput {
    const selectedTempIds = new Set(
      payload.questions.map((q) => q.questionId).filter((id) => id < 0),
    );
    if (selectedTempIds.size === 0) return payload;
    return {
      ...payload,
      uploadedQuestions: uploadedPool.filter((u) => selectedTempIds.has(u.tempId)),
    };
  }

  async function handleQuestionFileUpload(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setImportingFiles(true);
    setImportError('');
    setImportWarnings([]);
    setImportSummary('');
    try {
      const files = Array.from(fileList);
      const res = await importAssessmentQuestionFiles(files);
      const minExisting = uploadedPool.reduce((min, q) => Math.min(min, q.tempId), 0);
      const nextItems: UploadedAssessmentQuestion[] = res.questions.map((q, idx) => ({
        ...q,
        tempId: minExisting - idx - 1,
      }));
      setUploadedPool((prev) => [...prev, ...nextItems]);
      setImportWarnings(res.warnings);
      setImportSummary(
        `Extracted ${nextItems.length} question${nextItems.length === 1 ? '' : 's'} from ${res.fileCount} file${res.fileCount === 1 ? '' : 's'}.`,
      );
      if (nextItems.length === 0 && res.warnings.length === 0) {
        setImportError('No questions could be extracted from the uploaded file(s).');
      }
    } catch (err) {
      setImportError(apiError(err, 'Failed to parse uploaded file(s)'));
    } finally {
      setImportingFiles(false);
    }
  }

  function addAllUploaded() {
    const toAdd = uploadedPool.filter((u) => !selectedIds.has(u.tempId));
    if (toAdd.length === 0) return;
    set('questions', [
      ...form.questions,
      ...toAdd.map((u) => ({
        questionId: u.tempId,
        marks: DEFAULT_MARKS[u.difficulty] ?? 10,
      })),
    ]);
  }

  function clearUploadedPool() {
    setUploadedPool([]);
    setImportWarnings([]);
    setImportError('');
    setImportSummary('');
    set(
      'questions',
      form.questions.filter((q) => q.questionId > 0),
    );
  }

  async function saveReviewDraft() {
    const errors = validate(form, false);
    const firstBadStep = STEPS.find((s) => errors[s.key]?.length);
    setAttempted('draft');
    if (firstBadStep) {
      setStep(firstBadStep.key);
      return;
    }
    setSaving(true);
    setServerError('');
    try {
      const payload = withUploadedQuestions({ ...form, status: 'draft' });
      const result = generatedId
        ? await updateAssessment(generatedId, payload)
        : await createAssessment(payload);
      setGeneratedId(result.id);
      if (result.questions?.length) {
        set(
          'questions',
          result.questions.map((q) => ({ questionId: q.questionId, marks: q.marks })),
        );
      }
      setStep('publish');
    } catch (error) {
      setServerError(apiError(error));
    } finally {
      setSaving(false);
    }
  }

  function addQuestion(q: Question) {
    set('questions', [
      ...form.questions,
      {
        questionId: q.id,
        marks: q.questionType === 'mcq' ? 1 : (DEFAULT_MARKS[q.difficulty] ?? 10),
      },
    ]);
  }
  function removeQuestion(qid: number) {
    set(
      'questions',
      form.questions.filter((q) => q.questionId !== qid),
    );
  }
  function moveQuestion(idx: number, dir: -1 | 1) {
    const next = [...form.questions];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    set('questions', next);
  }
  function setMarks(qid: number, marks: number) {
    set(
      'questions',
      form.questions.map((q) => (q.questionId === qid ? { ...q, marks } : q)),
    );
  }
  function toggleLanguage(langId: number) {
    const cur = form.allowedLanguages;
    set(
      'allowedLanguages',
      cur.includes(langId) ? cur.filter((l) => l !== langId) : [...cur, langId],
    );
  }

  async function save(status: AssessmentStatus) {
    const payload = withUploadedQuestions({ ...form, status });
    const errors = validate(payload, status === 'published');
    const firstBadStep = STEPS.find((s) => errors[s.key]?.length);
    setAttempted(status);
    if (firstBadStep) {
      setStep(firstBadStep.key);
      return;
    }
    setSaving(true);
    setServerError('');
    try {
      if (generatedId) await updateAssessment(generatedId, payload);
      else await createAssessment(payload);
      navigate('/admin/assessments');
    } catch (err) {
      setServerError(apiError(err, 'Failed to save assessment'));
    } finally {
      setSaving(false);
    }
  }

  const stepIndex = STEPS.findIndex((s) => s.key === step);
  const errors = attempted ? validate(form, attempted === 'published') : {};

  if (loading) {
    return (
      <AdminLayout title={editId ? 'Edit Assessment' : 'Create Assessment'} maxWidth="max-w-6xl">
        <Spinner label="Loading..." />
      </AdminLayout>
    );
  }

  return (
    <AdminLayout
      title={editId ? 'Edit Assessment' : 'Create Assessment'}
      subtitle={
        editId ? (
          <span className="flex items-center gap-2">
            Currently{' '}
            <AvailabilityBadge value={originalStatus === 'published' ? 'open' : originalStatus} />
          </span>
        ) : (
          'Set up the test, pick questions, and configure how candidates take it'
        )
      }
      maxWidth="max-w-6xl"
      actions={
        <>
          <Link to="/admin/assessments" className="btn-ghost text-sm">
            Cancel
          </Link>
          <button
            onClick={() => (step === 'review' ? saveReviewDraft() : save('draft'))}
            disabled={saving}
            className="btn-outline text-sm"
          >
            <Save className="w-4 h-4" />{' '}
            {originalStatus === 'published' && editId ? 'Save & unpublish' : 'Save draft'}
          </button>
          <button
            onClick={() => save('published')}
            disabled={saving || step !== 'publish' || !generatedId}
            className="btn-primary text-sm"
          >
            <Rocket className="w-4 h-4" />{' '}
            {saving
              ? 'Saving...'
              : editId && originalStatus === 'published'
                ? 'Save changes'
                : 'Publish'}
          </button>
        </>
      }
    >
      {candidateCount > 0 && (
        <div className="mb-6 flex items-start gap-3 p-4 rounded-lg bg-amber-500/10 border border-amber-500/25 text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
          <p>
            {candidateCount} candidate{candidateCount === 1 ? ' has' : 's have'} already taken this
            assessment. Changing questions or marks will change how their existing results are
            scored.
          </p>
        </div>
      )}
      {serverError && (
        <div className="mb-6 p-4 rounded-lg bg-red-500/10 border border-red-500/25 text-sm text-red-700">
          {serverError}
        </div>
      )}

      {/* Stepper */}
      <div ref={rail} className="workflow-stepper flex gap-2 mb-6 overflow-x-auto">
        {STEPS.map((s, i) => {
          const hasError = !!errors[s.key]?.length;
          const active = s.key === step;
          return (
            <button
              key={s.key}
              aria-current={active ? 'step' : undefined}
              onClick={() => {
                if (s.key !== 'publish' || generatedId) setStep(s.key);
              }}
              className={`workflow-step flex items-center gap-2 px-4 py-2.5 rounded-lg border text-sm font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'border-primary-500 bg-primary-600/15 text-white'
                  : 'border-surface-800 bg-surface-900 text-surface-400 hover:text-white'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full text-xs flex items-center justify-center ${
                  hasError
                    ? 'bg-red-500 text-on-accent'
                    : active
                      ? 'bg-primary-500 text-on-accent'
                      : 'bg-surface-700 text-surface-300'
                }`}
              >
                {hasError ? '!' : i + 1}
              </span>
              {s.label}
              {s.key === 'questions' && form.questions.length > 0 && (
                <span className="text-xs text-surface-500">({form.questions.length})</span>
              )}
            </button>
          );
        })}
      </div>

      {errors[step]?.length ? (
        <ul className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-sm text-red-700 list-disc list-inside">
          {errors[step]!.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      ) : null}

      {/* Step 1: Details */}
      {step === 'details' && (
        <div className="card space-y-5 animate-fade-in">
          {!generatedId && form.questions.length === 0 && <JDPlanner bank={bank} form={form} />}
          <div>
            <label className="label" htmlFor="a-name">
              Assessment name *
            </label>
            <input
              id="a-name"
              className="input"
              placeholder="e.g. Campus Hiring 2026 — Round 1"
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              autoFocus
            />
          </div>
          <div>
            <label className="label" htmlFor="a-desc">
              Description
            </label>
            <textarea
              id="a-desc"
              className="input min-h-[80px]"
              placeholder="Shown to candidates on the assessment list"
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="a-instr">
              Instructions <span className="text-surface-500 font-normal">(Markdown)</span>
            </label>
            <textarea
              id="a-instr"
              className="input min-h-[140px] font-mono text-xs"
              value={form.instructions}
              onChange={(e) => set('instructions', e.target.value)}
            />
            <p className="text-xs text-surface-500 mt-1">
              Shown on the start screen before the timer begins.
            </p>
          </div>
        </div>
      )}

      {/* Step 2: Questions */}
      {step === 'questions' && (
        <div className="grid lg:grid-cols-2 gap-6 animate-fade-in">
          {/* Question source: Bank or File Upload */}
          <div className="card p-0 overflow-hidden flex flex-col">
            <div className="flex border-b border-surface-800 bg-surface-900/40">
              <button
                type="button"
                onClick={() => setSourceTab('bank')}
                className={`flex-1 px-4 py-3 text-xs font-semibold border-b-2 transition-colors ${
                  sourceTab === 'bank'
                    ? 'border-primary-500 text-white bg-surface-900/60'
                    : 'border-transparent text-surface-400 hover:text-surface-200'
                }`}
              >
                Question bank
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('upload')}
                className={`flex-1 px-4 py-3 text-xs font-semibold border-b-2 transition-colors flex items-center justify-center gap-1.5 ${
                  sourceTab === 'upload'
                    ? 'border-primary-500 text-white bg-surface-900/60'
                    : 'border-transparent text-surface-400 hover:text-surface-200'
                }`}
              >
                Upload from file
                {uploadedPool.length > 0 && (
                  <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-primary-600/20 text-primary-300">
                    {uploadedPool.length}
                  </span>
                )}
              </button>
            </div>

            {sourceTab === 'bank' ? (
              <>
                <div className="p-4 border-b border-surface-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-white">Question bank</h2>
                    <Link
                      to="/admin/questions/new"
                      className="text-xs text-primary-600 hover:text-primary-700"
                    >
                      + New question
                    </Link>
                  </div>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-surface-500" />
                    <input
                      className="input pl-9 py-1.5 text-sm"
                      placeholder="Search questions..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      className="input py-1.5 text-sm"
                      value={difficulty}
                      onChange={(e) => setDifficulty(e.target.value)}
                    >
                      <option value="">All difficulties</option>
                      <option value="easy">Easy</option>
                      <option value="medium">Medium</option>
                      <option value="hard">Hard</option>
                    </select>
                    <select
                      className="input py-1.5 text-sm"
                      value={tag}
                      onChange={(e) => setTag(e.target.value)}
                    >
                      <option value="">All topics</option>
                      {allTags.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                    <select
                      className="input py-1.5 text-sm sm:col-span-2"
                      aria-label="Question type"
                      value={bankQuestionType}
                      onChange={(e) => setBankQuestionType(e.target.value)}
                    >
                      <option value="">All types</option>
                      <option value="coding">Coding</option>
                      <option value="mcq">MCQ</option>
                    </select>
                  </div>
                </div>
                <ul className="divide-y divide-surface-800/60 overflow-y-auto max-h-[480px]">
                  {available.map((q) => (
                    <li
                      key={q.id}
                      className="flex items-center gap-3 px-4 py-3 hover:bg-surface-800/30"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-surface-100 truncate">{q.title}</p>
                        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                          <span className={`badge-${q.difficulty}`}>{q.difficulty}</span>
                          {parseJsonArray(q.tags)
                            .slice(0, 3)
                            .map((t) => (
                              <span key={t} className="text-[11px] text-surface-500">
                                #{t}
                              </span>
                            ))}
                          <span className="text-[11px] text-surface-600">
                            · {q._count?.testCases ?? 0} tests
                          </span>
                        </div>
                      </div>
                      <button
                        onClick={() => addQuestion(q)}
                        className="btn-outline text-xs px-2.5 py-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add
                      </button>
                    </li>
                  ))}
                  {available.length === 0 && (
                    <li className="text-sm text-surface-500 text-center py-10">
                      {bank.length === 0 ? 'The question bank is empty.' : 'No matching questions.'}
                    </li>
                  )}
                </ul>
              </>
            ) : (
              <div className="flex flex-col flex-1">
                <div className="p-4 border-b border-surface-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-white">Upload question files</h2>
                    {uploadedPool.length > 0 && (
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={addAllUploaded}
                          className="text-xs text-primary-400 hover:text-primary-300"
                        >
                          + Add all
                        </button>
                        <button
                          type="button"
                          onClick={clearUploadedPool}
                          className="text-xs text-surface-400 hover:text-surface-200"
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-surface-400">
                    Upload <span className="text-surface-200">.csv</span>,{' '}
                    <span className="text-surface-200">.pdf</span>,{' '}
                    <span className="text-surface-200">.md</span>,{' '}
                    <span className="text-surface-200">.txt</span>, or{' '}
                    <span className="text-surface-200">.zip</span> (containing multiple PDFs,
                    Markdown, TXT, or CSV files). Extracted questions are scoped to this assessment
                    only and are not added to the Question Bank.
                  </p>
                  <label className="flex flex-col items-center justify-center border border-dashed border-surface-700 hover:border-primary-500 rounded-lg p-5 cursor-pointer transition-colors bg-surface-900/30">
                    <input
                      type="file"
                      multiple
                      accept=".csv,.pdf,.md,.markdown,.txt,.zip"
                      disabled={importingFiles}
                      onChange={(e) => {
                        void handleQuestionFileUpload(e.target.files);
                        e.target.value = '';
                      }}
                      className="sr-only"
                    />
                    <span className="text-sm font-medium text-surface-200">
                      {importingFiles ? 'Parsing uploaded files…' : 'Choose file(s) or drop here'}
                    </span>
                    <span className="text-xs text-surface-500 mt-1">
                      Supports single files, multiple files, or .zip archives
                    </span>
                  </label>
                  {importError && (
                    <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded px-3 py-2">
                      {importError}
                    </p>
                  )}
                  {importSummary && (
                    <p className="text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded px-3 py-2">
                      {importSummary}
                    </p>
                  )}
                  {importWarnings.length > 0 && (
                    <ul className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded px-3 py-2 space-y-1">
                      {importWarnings.map((w, i) => (
                        <li key={i}>• {w}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {uploadedPool.length === 0 ? (
                  <p className="text-sm text-surface-500 text-center py-12 px-6">
                    Upload a CSV, PDF, Markdown, TXT, or ZIP file to extract questions into this
                    list.
                  </p>
                ) : (
                  <ul className="divide-y divide-surface-800/60 overflow-y-auto max-h-[460px]">
                    {uploadedPool.map((uq) => {
                      const alreadySelected = selectedIds.has(uq.tempId);
                      return (
                        <li
                          key={uq.tempId}
                          className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-surface-900/40"
                        >
                          <div className="min-w-0">
                            <p className="text-sm text-surface-100 truncate">{uq.title}</p>
                            <div className="flex items-center gap-2 mt-1 flex-wrap">
                              <span className={`badge-${uq.difficulty}`}>{uq.difficulty}</span>
                              {uq.tags.slice(0, 3).map((t) => (
                                <span key={t} className="text-xs text-surface-500">
                                  #{t}
                                </span>
                              ))}
                              <span className="text-[11px] text-surface-600">
                                · {uq.testCases.length} tests
                              </span>
                              {uq.sourceFile && (
                                <span className="text-[11px] text-surface-500 truncate max-w-[160px]">
                                  · {uq.sourceFile}
                                </span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={alreadySelected}
                            onClick={() => addQuestion(toDisplayQuestion(uq))}
                            className="btn-outline text-xs px-2.5 py-1 shrink-0"
                          >
                            {alreadySelected ? (
                              'Added'
                            ) : (
                              <>
                                <Plus className="w-3.5 h-3.5" /> Add
                              </>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>

          {/* Selected */}
          <div className="card p-0 overflow-hidden flex flex-col">
            <div className="p-4 border-b border-surface-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">
                Selected questions ({form.questions.length})
              </h2>
              <span className="text-sm text-surface-400">
                Total <span className="text-white font-semibold tabular-nums">{totalMarks}</span>{' '}
                marks
              </span>
            </div>
            {selectedQuestions.length === 0 ? (
              <p className="text-sm text-surface-500 text-center py-16 px-6">
                Add questions from the bank. MCQs default to 1 mark each. Coding defaults: easy 10,
                medium 20, hard 30. You can change them.
              </p>
            ) : (
              <ol className="divide-y divide-surface-800/60 overflow-y-auto max-h-[540px]">
                {selectedQuestions.map((sq, idx) => (
                  <li key={sq.questionId} className="flex items-center gap-3 px-4 py-3">
                    <span className="w-6 h-6 rounded-md bg-surface-800 text-xs text-surface-300 flex items-center justify-center shrink-0">
                      {idx + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-surface-100 truncate">
                        {sq.question?.title ?? `Question #${sq.questionId}`}
                      </p>
                      {sq.question && (
                        <span className={`badge-${sq.question.difficulty} mt-1`}>
                          {sq.question.difficulty}
                        </span>
                      )}
                    </div>
                    <label className="flex items-center gap-1.5 text-xs text-surface-400">
                      <input
                        type="number"
                        min={1}
                        max={1000}
                        className="input w-16 py-1 px-2 text-sm text-right"
                        value={Number.isNaN(sq.marks) ? '' : sq.marks}
                        onChange={(e) => setMarks(sq.questionId, parseInt(e.target.value))}
                        aria-label={`Marks for ${sq.question?.title}`}
                      />
                      marks
                    </label>
                    <div className="flex flex-col">
                      <button
                        onClick={() => moveQuestion(idx, -1)}
                        disabled={idx === 0}
                        className="btn-ghost p-0.5"
                        title="Move up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => moveQuestion(idx, 1)}
                        disabled={idx === selectedQuestions.length - 1}
                        className="btn-ghost p-0.5"
                        title="Move down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <button
                      onClick={() => removeQuestion(sq.questionId)}
                      className="btn-ghost p-1.5 text-red-600 hover:bg-red-500/10"
                      title="Remove"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}

      {/* Step 3: Configuration */}
      {step === 'config' && (
        <div className="grid lg:grid-cols-2 gap-6 animate-fade-in">
          <div className="card space-y-5">
            <h2 className="text-sm font-semibold text-white">Timing & scoring</h2>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label flex items-center gap-1.5" htmlFor="a-time">
                  <Clock className="w-3.5 h-3.5" /> Duration (minutes)
                </label>
                <input
                  id="a-time"
                  type="number"
                  min={1}
                  max={600}
                  className="input"
                  value={Number.isNaN(form.timeLimitMinutes) ? '' : form.timeLimitMinutes}
                  onChange={(e) => set('timeLimitMinutes', parseInt(e.target.value))}
                />
              </div>
              <div>
                <label className="label flex items-center gap-1.5" htmlFor="a-pass">
                  <Target className="w-3.5 h-3.5" /> Passing score (%)
                </label>
                <input
                  id="a-pass"
                  type="number"
                  min={0}
                  max={100}
                  className="input"
                  value={Number.isNaN(form.passingScore) ? '' : form.passingScore}
                  onChange={(e) => set('passingScore', parseInt(e.target.value))}
                />
              </div>
            </div>
            <p className="text-xs text-surface-500 -mt-2">
              {totalMarks > 0 && Number.isFinite(form.passingScore)
                ? `Candidates need ${Math.ceil((form.passingScore / 100) * totalMarks)} of ${totalMarks} marks to pass.`
                : 'Score is the percentage of total marks earned across all test cases.'}
            </p>

            <div className="pt-2 border-t border-surface-800">
              <h3 className="text-sm font-semibold text-white flex items-center gap-1.5 mb-1">
                <Calendar className="w-4 h-4" /> Availability window
              </h3>
              <p className="text-xs text-surface-500 mb-3">
                Leave empty to allow candidates to start any time. Candidates already mid-test can
                always finish.
              </p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="label" htmlFor="a-start">
                    Opens
                  </label>
                  <input
                    id="a-start"
                    type="datetime-local"
                    className="input"
                    value={toLocalInputValue(form.startAt)}
                    onChange={(e) =>
                      set('startAt', e.target.value ? new Date(e.target.value).toISOString() : null)
                    }
                  />
                </div>
                <div>
                  <label className="label" htmlFor="a-end">
                    Closes
                  </label>
                  <input
                    id="a-end"
                    type="datetime-local"
                    className="input"
                    value={toLocalInputValue(form.endAt)}
                    onChange={(e) =>
                      set('endAt', e.target.value ? new Date(e.target.value).toISOString() : null)
                    }
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="card space-y-4">
            <h2 className="text-sm font-semibold text-white">Candidate experience</h2>
            <Toggle
              icon={BarChart3}
              label="Record code evolution"
              hint="Save code revisions and run outcomes for admin review. Applies to new attempts."
              checked={!!form.recordReplay}
              onChange={(v) => set('recordReplay', v)}
            />
            <Toggle
              icon={Shuffle}
              label="Shuffle question order"
              hint="Each candidate gets a different (but stable) question order."
              checked={form.shuffleQuestions}
              onChange={(v) => set('shuffleQuestions', v)}
            />
            <Toggle
              icon={BarChart3}
              label="Show results to candidates"
              hint="If off, candidates only see a confirmation after submitting; you still see the full evaluation."
              checked={form.showResults}
              onChange={(v) => set('showResults', v)}
            />
            <div className="p-4 rounded-lg bg-surface-800/50 border border-surface-700">
              <p className="text-sm font-medium text-surface-100 flex items-center gap-2">
                <Code2 className="w-5 h-5 text-primary-600" /> Allowed languages
              </p>
              <p className="text-xs text-surface-500 mt-0.5 mb-3">
                None selected = all languages allowed.
              </p>
              <div className="flex flex-wrap gap-2">
                {LANGUAGES.map((l) => {
                  const on = form.allowedLanguages.includes(l.id);
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => toggleLanguage(l.id)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border transition-colors ${
                        on
                          ? 'border-primary-500 bg-primary-600/15 text-white'
                          : 'border-surface-700 text-surface-400 hover:text-white'
                      }`}
                    >
                      {on && <Check className="w-3.5 h-3.5" />} {l.name}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Step 4: Review */}
      {step === 'review' && (
        <div className="grid lg:grid-cols-3 gap-6 animate-fade-in">
          <div className="card lg:col-span-2 space-y-4">
            <div>
              <h2 className="text-xl font-bold text-white">
                {form.name || <span className="text-surface-500">Untitled assessment</span>}
              </h2>
              {form.description && (
                <p className="text-sm text-surface-400 mt-1">{form.description}</p>
              )}
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-surface-500 uppercase tracking-wider border-b border-surface-800">
                  <th className="text-left font-medium py-2">#</th>
                  <th className="text-left font-medium py-2">Question</th>
                  <th className="text-left font-medium py-2">Difficulty</th>
                  <th className="text-right font-medium py-2">Marks</th>
                </tr>
              </thead>
              <tbody ref={rows} className="divide-y divide-surface-800/60">
                {selectedQuestions.map((sq, i) => (
                  <tr key={sq.questionId}>
                    <td className="py-2 text-surface-500">{i + 1}</td>
                    <td className="py-2 text-surface-100">{sq.question?.title}</td>
                    <td className="py-2">
                      {sq.question && (
                        <span className={`badge-${sq.question.difficulty}`}>
                          {sq.question.difficulty}
                        </span>
                      )}
                    </td>
                    <td className="py-2 text-right tabular-nums text-surface-200">{sq.marks}</td>
                  </tr>
                ))}
                {selectedQuestions.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-surface-500">
                      No questions selected
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr className="border-t border-surface-700">
                  <td colSpan={3} className="py-2 text-right text-surface-400">
                    Total
                  </td>
                  <td className="py-2 text-right font-semibold text-white tabular-nums">
                    {totalMarks}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="card space-y-3 text-sm">
            <h3 className="font-semibold text-white">Configuration</h3>
            {[
              ['Question count', String(form.questionCount)],
              ['Difficulty', form.difficulty || 'mixed'],
              ['Question types', form.questionTypes?.join(', ') || 'coding'],
              ['Candidate emails', form.allowedEmails?.join(', ') || 'All'],
              ['Attempts', String(form.maxAttempts)],
              ['Duration', `${form.timeLimitMinutes} minutes`],
              ['Passing score', `${form.passingScore}%`],
              ['Opens', form.startAt ? formatDate(form.startAt) : 'Immediately'],
              ['Closes', form.endAt ? formatDate(form.endAt) : 'No deadline'],
              ['Question order', form.shuffleQuestions ? 'Shuffled per candidate' : 'Fixed'],
              [
                'Languages',
                form.allowedLanguages.length
                  ? LANGUAGES.filter((l) => form.allowedLanguages.includes(l.id))
                      .map((l) => l.name)
                      .join(', ')
                  : 'All',
              ],
              ['Results to candidate', form.showResults ? 'Shown' : 'Hidden'],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4">
                <span className="text-surface-500">{k}</span>
                <span className="text-surface-200 text-right">{v}</span>
              </div>
            ))}
            <p className="text-xs text-surface-500 pt-3 border-t border-surface-800">
              <strong className="text-surface-300">Publish</strong> makes it visible to candidates.{' '}
              <strong className="text-surface-300">Save draft</strong> keeps it hidden.
            </p>
          </div>
        </div>
      )}

      {step === 'config' && (
        <div className="card mt-5 grid md:grid-cols-2 gap-4">
          <label className="label">
            Question count
            <input
              className="input mt-2"
              type="number"
              min={1}
              max={100}
              value={form.questionCount}
              onChange={(e) => set('questionCount', Number(e.target.value))}
            />
          </label>
          <label className="label">
            Difficulty
            <select
              className="input mt-2"
              value={form.difficulty}
              onChange={(e) => set('difficulty', e.target.value as AssessmentInput['difficulty'])}
            >
              {['mixed', 'easy', 'medium', 'hard'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <fieldset className="space-y-2">
            <legend className="label">Question types</legend>
            <div className="flex flex-wrap gap-5">
              {[
                { value: 'coding', label: 'Coding' },
                { value: 'mcq', label: 'MCQ' },
                { value: 'sql', label: 'SQL' },
                { value: 'debugging', label: 'Debugging' },
              ].map((type) => (
                <label key={type.value} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.questionTypes?.includes(type.value) ?? false}
                    onChange={(event) =>
                      set(
                        'questionTypes',
                        event.target.checked
                          ? [...(form.questionTypes ?? []), type.value]
                          : (form.questionTypes ?? []).filter((value) => value !== type.value),
                      )
                    }
                  />
                  {type.label}
                </label>
              ))}
            </div>
            <p className="text-xs text-surface-400">
              Select all question formats used in this assessment.
            </p>
          </fieldset>
          <label className="label">
            Maximum attempts
            <input
              className="input mt-2"
              type="number"
              min={1}
              max={10}
              value={form.maxAttempts}
              onChange={(e) => set('maxAttempts', Number(e.target.value))}
            />
          </label>
          <label className="label">
            Allowed candidate emails
            <StringListInput
              placeholder="Leave empty for all candidates"
              value={form.allowedEmails ?? []}
              onChange={(values) => set('allowedEmails', values)}
            />
          </label>
          <p className="text-xs text-surface-500 md:col-span-2">
            Allowed candidate emails restrict access to the listed candidates. An empty list allows
            all eligible candidates. Published questions must match the configured count, difficulty
            and question types.
          </p>
        </div>
      )}
      {step === 'publish' && (
        <div className="card space-y-4">
          <h2 className="text-xl font-semibold">Publish assessment</h2>
          <p>
            {generatedId
              ? 'The assessment draft is ready. Publish to open it to eligible candidates within its validity window.'
              : 'Save the assessment as a draft from Review before publishing.'}
          </p>
          <button
            className="btn-primary"
            disabled={saving || !generatedId}
            onClick={() => save('published')}
          >
            {saving ? 'Publishing…' : 'Publish'}
          </button>
        </div>
      )}

      {/* Step navigation */}
      <div className="flex justify-between mt-6">
        <button
          onClick={() => setStep(STEPS[stepIndex - 1].key)}
          disabled={stepIndex === 0}
          className="btn-ghost text-sm"
        >
          ← Back
        </button>
        {stepIndex < STEPS.length - 1 && (
          <button
            disabled={saving}
            onClick={() =>
              step === 'review' ? saveReviewDraft() : setStep(STEPS[stepIndex + 1].key)
            }
            className="btn-outline text-sm"
          >
            Next: {STEPS[stepIndex + 1].label} →
          </button>
        )}
      </div>
    </AdminLayout>
  );
}
