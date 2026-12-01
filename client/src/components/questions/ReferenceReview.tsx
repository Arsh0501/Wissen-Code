import { useEffect, useState } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Plus, Trash2, CheckCircle2, XCircle, Sparkles } from 'lucide-react';
import {
  apiData,
  workflowKeys,
  type QuestionContent,
  type QuestionDraft,
  type QuestionExecution,
  type CaseDiagnosis,
} from '../../services/workflows';
import { apiError } from '../../services/api';

const diagnosisLabels = {
  test_case: 'Likely test case issue',
  solution: 'Likely solution issue',
  starter_code: 'Likely input/output handling issue',
  both: 'Issues in code and test case',
  neither: 'No issue identified',
  inconclusive: 'Inconclusive',
};
type TestCase = QuestionContent['testCases'][number];
type CaseEvidence = {
  context: string;
  entries: { signature: string; result: QuestionExecution }[];
};
const caseSignature = (test: TestCase) => JSON.stringify([test.input, test.expectedOutput]);
export default function ReferenceReview({
  draft,
  dirty,
  disabled,
  onDirtyChange,
  onBusyChange,
  onEditStarter,
  onEditSolution,
}: {
  draft: QuestionDraft;
  dirty: boolean;
  disabled: boolean;
  onDirtyChange?: (value: boolean) => void;
  onBusyChange?: (value: boolean) => void;
  onEditStarter?: () => void;
  onEditSolution?: () => void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [diagnoses, setDiagnoses] = useState<Record<number, CaseDiagnosis>>({});
  const [diagnosisErrors, setDiagnosisErrors] = useState<Record<number, string>>({});
  const [aiIndex, setAiIndex] = useState<number | null>(null);
  const [checkingIndex, setCheckingIndex] = useState<number | null>(null);
  function clearDiagnoses() {
    setDiagnoses({});
    setDiagnosisErrors({});
  }

  const savedCases = draft.content && 'testCases' in draft.content ? draft.content.testCases : [];
  const [cases, setCases] = useState<TestCase[]>(savedCases);
  const content = draft.content as QuestionContent;
  const executionContext = JSON.stringify({
    solution: content.referenceSolution ?? content.expectedSolutionPython,
    starters: content.starterCodes,
    legacyStarter: content.starterCodePython,
    statement: content.statement,
    inputFormat: content.inputFormat,
    outputFormat: content.outputFormat,
    constraints: content.constraints,
    functionSignature: content.functionSignature,
  });
  const evidenceKey = ['coding-case-evidence', draft.id];
  const { data: evidence } = useQuery<CaseEvidence>({
    queryKey: evidenceKey,
    queryFn: skipToken,
    enabled: false,
    gcTime: 30 * 60 * 1000,
    initialData: { context: executionContext, entries: [] },
  });
  const [changedIndices, setChangedIndices] = useState<Set<number>>(new Set());
  function recordResults(executions: QuestionExecution[], sourceCases = cases) {
    queryClient.setQueryData<CaseEvidence>(evidenceKey, (old) => {
      const entries = new Map(
        (old?.context === executionContext ? old.entries : []).map((entry) => [
          entry.signature,
          entry,
        ]),
      );
      for (const result of executions) {
        const test = sourceCases[result.index];
        if (test) entries.set(caseSignature(test), { signature: caseSignature(test), result });
      }
      return { context: executionContext, entries: [...entries.values()].slice(-60) };
    });
  }
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const casesDirty = JSON.stringify(cases) !== JSON.stringify(savedCases);
  const ready = cases.length >= 10 && cases.every((test) => test.expectedOutput.trim());
  const resultByCase = new Map<string, QuestionExecution>();
  if (draft.referenceVerified)
    for (const result of draft.referenceVerification?.executions ?? []) {
      const test = savedCases[result.index];
      if (test) resultByCase.set(caseSignature(test), result);
    }
  if (evidence?.context === executionContext)
    for (const entry of evidence.entries) resultByCase.set(entry.signature, entry.result);
  const currentResults = cases.flatMap((test, index) => {
    const result = changedIndices.has(index) ? undefined : resultByCase.get(caseSignature(test));
    return result ? [{ ...result, index }] : [];
  });
  const pendingCases = cases.length - currentResults.length;
  const verified =
    draft.referenceVerified &&
    !dirty &&
    !casesDirty &&
    !currentResults.some((result) => !result.passed);
  useEffect(() => {
    if (draft.referenceVerified && draft.referenceVerification?.executions?.length)
      recordResults(draft.referenceVerification.executions, savedCases);
  }, [draft.id, draft.revision, executionContext]);
  useEffect(() => {
    onDirtyChange?.(casesDirty);
  }, [casesDirty, onDirtyChange]);
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(
    () => () => {
      onDirtyChange?.(false);
      onBusyChange?.(false);
    },
    [onDirtyChange, onBusyChange],
  );
  function edit(index: number, fields: Partial<TestCase>) {
    setCases((old) => old.map((test, i) => (i === index ? { ...test, ...fields } : test)));
    if ('input' in fields || 'expectedOutput' in fields)
      setChangedIndices((old) => new Set([...old, index]));
    setDiagnoses((old) => {
      const next = { ...old };
      delete next[index];
      return next;
    });
    setDiagnosisErrors((old) => {
      const next = { ...old };
      delete next[index];
      return next;
    });
    setError('');
  }
  async function saveCases() {
    if (new Set(cases.map((test) => test.input)).size !== cases.length) {
      setError('Use distinct test inputs.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiData(`/ai/coding/${draft.id}`, 'put', {
        revision: draft.revision,
        stage: 'tests',
        data: cases,
      });
      await queryClient.invalidateQueries({ queryKey: workflowKeys.drafts });
    } catch (error) {
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }
  async function verifyCase(index: number) {
    if (busy || disabled || dirty) return;
    setBusy(true);
    setCheckingIndex(index);
    setError('');
    try {
      const report = await apiData<{ revision: number; execution: QuestionExecution }>(
        `/ai/drafts/${draft.id}/verify-case`,
        'post',
        {
          revision: draft.revision,
          index,
          testCase: { input: cases[index].input, expectedOutput: cases[index].expectedOutput },
        },
      );
      if (report.revision !== draft.revision || report.execution.index !== index)
        throw new Error('Draft changed. Save and check again.');
      recordResults([report.execution]);
      setChangedIndices((old) => {
        const next = new Set(old);
        next.delete(index);
        return next;
      });
      setDiagnoses((old) => {
        const next = { ...old };
        delete next[index];
        return next;
      });
    } catch (error) {
      setError(apiError(error));
    } finally {
      setCheckingIndex(null);
      setBusy(false);
    }
  }
  async function verify() {
    setBusy(true);
    setError('');
    clearDiagnoses();
    try {
      const updated = await apiData<QuestionDraft>(
        `/ai/drafts/${draft.id}/verify-reference`,
        'post',
        {
          revision: draft.revision,
          mode: 'generated',
        },
      );
      recordResults(
        updated.referenceVerification?.executions ?? [],
        updated.content && 'testCases' in updated.content ? updated.content.testCases : cases,
      );
      setChangedIndices(new Set());
      await queryClient.invalidateQueries({ queryKey: workflowKeys.drafts });
    } catch (error) {
      const report = (
        error as { response?: { data?: { revision?: number; executions?: QuestionExecution[] } } }
      ).response?.data;
      if (report?.revision === draft.revision && Array.isArray(report.executions)) {
        recordResults(report.executions);
        setChangedIndices(new Set());
        setExpandedIndex(report.executions.find((result) => !result.passed)?.index ?? null);
      }
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }
  async function askAI(indices: number[]) {
    if (dirty || casesDirty || busy) return;
    setBusy(true);
    try {
      for (const index of indices) {
        setAiIndex(index);
        setDiagnosisErrors((old) => {
          const next = { ...old };
          delete next[index];
          return next;
        });
        try {
          const report = await apiData<CaseDiagnosis>(
            `/ai/coding/${draft.id}/diagnose-case`,
            'post',
            { revision: draft.revision, index },
          );
          if (report.revision !== draft.revision || report.index !== index)
            throw new Error('Draft changed. Save and ask AI again.');
          setDiagnoses((old) => ({ ...old, [index]: report }));
        } catch (error) {
          setDiagnosisErrors((old) => ({ ...old, [index]: apiError(error) }));
          setExpandedIndex(index);
          break;
        }
      }
    } finally {
      setAiIndex(null);
      setBusy(false);
    }
  }
  return (
    <section aria-label="Reference verification" className="space-y-3 min-w-0">
      <fieldset disabled={busy || disabled} className="space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-surface-700 p-3">
          <span
            role="status"
            className={`text-sm font-medium ${verified ? 'text-emerald-600' : 'text-surface-300'}`}
          >
            {resultByCase.size
              ? `${currentResults.filter((result) => result.passed).length} / ${cases.length} passed${pendingCases ? ` · ${pendingCases} ${pendingCases === 1 ? 'needs' : 'need'} verification` : ''}`
              : verified
                ? `${cases.length} test cases passed`
                : `${cases.length} test cases`}
          </span>
          <div className="flex flex-wrap gap-2">
            {onEditStarter && (
              <button
                type="button"
                className="btn-outline text-sm"
                disabled={casesDirty}
                onClick={onEditStarter}
              >
                Edit starter code
              </button>
            )}
            {onEditSolution && (
              <button
                type="button"
                className="btn-outline text-sm"
                disabled={casesDirty}
                onClick={onEditSolution}
              >
                Edit solution
              </button>
            )}
            <button
              type="button"
              className="btn-primary"
              disabled={dirty || casesDirty || !ready}
              onClick={() => void verify()}
            >
              {busy
                ? aiIndex !== null
                  ? `Reviewing test ${aiIndex + 1}...`
                  : checkingIndex !== null
                    ? `Checking test ${checkingIndex + 1}...`
                    : 'Working...'
                : 'Check all test cases'}
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-outline text-sm"
            disabled={cases.length >= 30}
            onClick={() => {
              setCases((old) => [
                ...old,
                {
                  input: '',
                  expectedOutput: '',
                  isSample: false,
                  isEdgeCase: false,
                  description: 'Manually added test case',
                },
              ]);

              setError('');
              setExpandedIndex(cases.length);
            }}
          >
            <Plus className="h-4 w-4" />
            Add test case
          </button>
          {currentResults.some((result) => !result.passed) && (
            <button
              type="button"
              className="btn-outline text-sm"
              disabled={dirty || casesDirty}
              onClick={() =>
                void askAI(
                  currentResults.filter((result) => !result.passed).map((result) => result.index),
                )
              }
            >
              <Sparkles className="h-4 w-4" />
              {aiIndex !== null ? `Reviewing test ${aiIndex + 1}...` : 'Ask AI for failed cases'}
            </button>
          )}
          {casesDirty && (
            <>
              <button
                type="button"
                className="btn-primary text-sm"
                disabled={
                  !ready ||
                  !cases.some((test) => test.isSample) ||
                  !cases.some((test) => !test.isSample)
                }
                onClick={() => void saveCases()}
              >
                Save test cases
              </button>
              <button
                type="button"
                className="btn-ghost text-sm"
                onClick={() => {
                  setCases(savedCases);
                  setChangedIndices(new Set());
                  clearDiagnoses();
                  setError('');
                  setExpandedIndex(null);
                }}
              >
                Discard case edits
              </button>
              <span className="text-xs text-amber-600">
                Check a case below, or save edits to check all test cases.
              </span>
            </>
          )}
        </div>
        {!ready && (
          <p className="text-sm text-amber-600">
            Generate inputs and expected outputs in Test cases before verification. Keep 10–30
            cases.
          </p>
        )}
        {dirty && (
          <p className="text-sm text-amber-600">Save edits before verifying the solution.</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-500">
            {error}
          </p>
        )}
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 items-start gap-3">
          {cases.map((test, index) => {
            const result = currentResults.find((result) => result.index === index);
            const advice = diagnoses[index];
            return (
              <details
                key={index}
                open={expandedIndex === index}
                onToggle={(event) => {
                  if (event.currentTarget.open) setExpandedIndex(index);
                  else setExpandedIndex((current) => (current === index ? null : current));
                }}
                className={`group min-w-0 rounded-xl border bg-surface-900 ${expandedIndex === index ? 'sm:col-span-2 xl:col-span-3' : ''} ${result ? (result.passed ? 'border-emerald-500/40' : 'border-red-500/40') : 'border-surface-700'}`}
              >
                <summary className="flex cursor-pointer flex-wrap items-center gap-2 p-3 text-sm font-medium list-none [&::-webkit-details-marker]:hidden">
                  <span>Test {index + 1}</span>
                  <span className="badge text-xs">{test.isSample ? 'Sample' : 'Hidden'}</span>
                  {result && (
                    <span
                      className={`inline-flex items-center gap-1 text-xs ${result.passed ? 'text-emerald-600' : 'text-red-500'}`}
                    >
                      {result.passed ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <XCircle className="h-3 w-3" />
                      )}
                      {result.passed ? 'Passed' : result.status}
                    </span>
                  )}
                  {!result && resultByCase.size > 0 && (
                    <span className="text-xs text-amber-600">Needs verification</span>
                  )}
                  {advice && (
                    <span className="text-xs text-primary-500">
                      {diagnosisLabels[advice.diagnosis.verdict]}
                    </span>
                  )}
                  <ChevronDown
                    aria-hidden="true"
                    className="ml-auto h-4 w-4 shrink-0 text-primary-400 transition-transform group-open:rotate-180"
                  />
                </summary>
                <div className="space-y-3 border-t border-surface-700 p-3">
                  <div
                    className={`grid grid-cols-1 gap-3 ${result ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}
                  >
                    {(['input', 'expectedOutput'] as const).map((field) => (
                      <label key={field} className="label min-w-0">
                        {field === 'input' ? 'Input' : 'Expected output'} {index + 1}
                        <textarea
                          className="input mt-1 font-mono text-xs"
                          rows={3}
                          value={test[field]}
                          onChange={(event) => edit(index, { [field]: event.target.value })}
                        />
                      </label>
                    ))}
                    {result && (
                      <div className="min-w-0">
                        <h4 className="mb-2 text-xs font-semibold">Actual output</h4>
                        <pre className="sample-box min-h-20 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">
                          {result.actualOutput || '(no output)'}
                        </pre>
                        {result.details && (
                          <>
                            <h4 className="mt-3 mb-2 text-xs font-semibold">
                              Compiler / runtime details
                            </h4>
                            <pre className="sample-box max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">
                              {result.details}
                            </pre>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn-primary text-sm mt-4"
                      aria-label={`Check test case ${index + 1}`}
                      disabled={dirty || !test.expectedOutput.trim()}
                      onClick={() => void verifyCase(index)}
                    >
                      {checkingIndex === index ? 'Checking...' : 'Check this test case'}
                    </button>
                    <label className="label w-40">
                      Visibility {index + 1}
                      <select
                        className="input mt-1"
                        value={test.isSample ? 'sample' : 'hidden'}
                        onChange={(event) =>
                          edit(index, { isSample: event.target.value === 'sample' })
                        }
                      >
                        <option value="sample">Sample</option>
                        <option value="hidden">Hidden</option>
                      </select>
                    </label>
                    {result && (
                      <button
                        type="button"
                        className="btn-outline text-sm mt-4"
                        aria-label={`Ask AI about test ${index + 1}`}
                        disabled={dirty || casesDirty}
                        onClick={() => void askAI([index])}
                      >
                        <Sparkles className="h-4 w-4" />
                        {aiIndex === index ? 'Reviewing...' : advice ? 'Ask AI again' : 'Ask AI'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-ghost text-red-500 mt-4"
                      aria-label={`Remove test case ${index + 1}`}
                      disabled={cases.length <= 10}
                      onClick={() => {
                        setCases((old) => old.filter((_, i) => i !== index));
                        setChangedIndices(
                          (old) =>
                            new Set(
                              [...old]
                                .filter((i) => i !== index)
                                .map((i) => (i > index ? i - 1 : i)),
                            ),
                        );
                        clearDiagnoses();
                        setError('');
                        setExpandedIndex(null);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  {diagnosisErrors[index] && (
                    <p role="alert" className="text-sm text-red-500">
                      {diagnosisErrors[index]}
                    </p>
                  )}
                  {advice && (
                    <section
                      aria-label={`AI review for test ${index + 1}`}
                      className="rounded-xl border border-primary-500/30 bg-primary-500/5 p-3 space-y-3 text-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="font-semibold text-primary-500">
                          {diagnosisLabels[advice.diagnosis.verdict]}
                        </h4>
                        <span className="badge">
                          AI suggestion · {advice.diagnosis.confidence} confidence
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap break-words">
                        {advice.diagnosis.explanation}
                      </p>
                      <ul className="list-disc pl-5 space-y-1">
                        {advice.diagnosis.evidence.map((item, i) => (
                          <li key={i} className="break-words">
                            {item}
                          </li>
                        ))}
                      </ul>
                      <div className="grid sm:grid-cols-2 gap-3 text-xs">
                        <div className="min-w-0">
                          <h5 className="font-semibold mb-1">Actual output from AI recheck</h5>
                          <pre className="sample-box max-h-32 overflow-auto whitespace-pre-wrap break-words">
                            {advice.execution.actualOutput || '(no output)'}
                          </pre>
                        </div>
                        {advice.diagnosis.suggestedExpectedOutput !== null && (
                          <div className="min-w-0">
                            <h5 className="font-semibold mb-1">AI-suggested expected output</h5>
                            <pre className="sample-box max-h-32 overflow-auto whitespace-pre-wrap break-words">
                              {advice.diagnosis.suggestedExpectedOutput || '(empty)'}
                            </pre>
                          </div>
                        )}
                      </div>
                      <p className="whitespace-pre-wrap break-words">
                        <span className="font-semibold">Suggested correction: </span>
                        {advice.diagnosis.suggestedAction}
                      </p>
                    </section>
                  )}
                </div>
              </details>
            );
          })}
        </div>
      </fieldset>
    </section>
  );
}
