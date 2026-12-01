import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, adminUser } from '../../test/test-utils';
import api from '../../services/api';
import ReferenceReview from './ReferenceReview';
import type { QuestionDraft } from '../../services/workflows';
const draft = {
  id: 5,
  revision: 1,
  referenceVerified: false,
  content: {
    questionType: 'coding',
    testCases: Array.from({ length: 10 }, (_, i) => ({
      input: String(i),
      expectedOutput: String(i),
      isSample: i < 2,
    })),
  },
} as QuestionDraft;

it('checks only an edited case and preserves the other cases and full verification state', async () => {
  const user = userEvent.setup();
  const executions = (draft.content as any).testCases.map((test: any, index: number) => ({
    index,
    passed: true,
    status: 'Passed',
    actualOutput: test.expectedOutput,
    expectedOutput: test.expectedOutput,
  }));
  vi.mocked(api.request).mockResolvedValue({
    data: {
      revision: 1,
      execution: {
        index: 0,
        passed: false,
        status: 'Output mismatch',
        expectedOutput: '42',
        actualOutput: '0',
      },
    },
  });
  renderWithProviders(
    <ReferenceReview
      draft={
        {
          ...draft,
          referenceVerified: true,
          referenceVerification: { executions },
        } as QuestionDraft
      }
      dirty={false}
      disabled={false}
    />,
    { loggedInAs: adminUser },
  );
  await user.click(screen.getByText('Test 1').closest('summary')!);
  await user.clear(screen.getByLabelText('Expected output 1'));
  await user.type(screen.getByLabelText('Expected output 1'), '42');
  await user.click(screen.getByRole('button', { name: 'Check test case 1' }));
  await waitFor(() =>
    expect(screen.getByText('Test 1').closest('summary')).toHaveTextContent('Output mismatch'),
  );
  expect(api.request).toHaveBeenCalledTimes(1);
  expect(api.request).toHaveBeenCalledWith(
    expect.objectContaining({
      url: '/ai/drafts/5/verify-case',
      method: 'post',
      data: { revision: 1, index: 0, testCase: { input: '0', expectedOutput: '42' } },
    }),
  );
  expect(screen.getByText('Test 2').closest('summary')).toHaveTextContent('Passed');
  expect(screen.getByLabelText('Expected output 1')).toHaveValue('42');
  expect(
    within(screen.getByText('Test 1').closest('details')!).getByText('Actual output'),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Save test cases' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Check all test cases' })).toBeDisabled();
});
it('verifies all saved input/output pairs without a confirmation form', async () => {
  vi.mocked(api.request).mockResolvedValue({ data: {} });
  const user = userEvent.setup();
  renderWithProviders(<ReferenceReview draft={draft} dirty={false} disabled={false} />, {
    loggedInAs: adminUser,
  });
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(screen.queryByText('Review confirmation')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Check all test cases' }));
  await waitFor(() =>
    expect(api.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: '/ai/drafts/5/verify-reference',
        data: { revision: 1, mode: 'generated' },
      }),
    ),
  );
});
it('blocks missing generated outputs so old drafts cannot bypass verification', () => {
  renderWithProviders(
    <ReferenceReview
      draft={{
        ...draft,
        content: {
          ...draft.content,
          testCases: [{ input: '0', expectedOutput: '', isSample: true }],
        } as QuestionDraft['content'],
      }}
      dirty={false}
      disabled={false}
    />,
    { loggedInAs: adminUser },
  );
  expect(screen.getByRole('button', { name: 'Check all test cases' })).toBeDisabled();
  expect(screen.getByText(/Generate inputs and expected outputs/)).toBeInTheDocument();
});
it('blocks execution until edits are saved', () => {
  renderWithProviders(<ReferenceReview draft={draft} dirty disabled={false} />, {
    loggedInAs: adminUser,
  });
  expect(screen.getByRole('button', { name: 'Check all test cases' })).toBeDisabled();
});
it('shows case failures from the server without claiming success', async () => {
  vi.mocked(api.request).mockRejectedValue(new Error('Test cases 2 failed'));
  renderWithProviders(<ReferenceReview draft={draft} dirty={false} disabled={false} />, {
    loggedInAs: adminUser,
  });
  await userEvent.click(screen.getByRole('button', { name: 'Check all test cases' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Test cases 2 failed'));
  expect(screen.queryByText('10 test cases passed')).not.toBeInTheDocument();
});
it('shows saved success and keeps case details collapsed until opened', async () => {
  renderWithProviders(
    <ReferenceReview
      draft={{ ...draft, referenceVerified: true }}
      dirty={false}
      disabled={false}
    />,
    { loggedInAs: adminUser },
  );
  expect(screen.getByText('10 test cases passed')).toBeInTheDocument();
  const summary = screen.getByText('Test 1').closest('summary')!;
  expect(summary.parentElement).not.toHaveAttribute('open');
  await userEvent.click(summary);
  expect(summary.parentElement).toHaveAttribute('open');
});

it('shows actual and expected output for failed verification and allows correcting a test', async () => {
  const user = userEvent.setup();
  const onDirtyChange = vi.fn();
  vi.mocked(api.request).mockRejectedValue({
    response: {
      data: {
        error: 'Test cases 1 failed',
        revision: 1,
        executions: [
          {
            index: 0,
            passed: false,
            status: 'Output mismatch',
            expectedOutput: '0',
            actualOutput: '99',
            details: 'Diagnostic text',
          },
        ],
      },
    },
  });
  renderWithProviders(
    <ReferenceReview draft={draft} dirty={false} disabled={false} onDirtyChange={onDirtyChange} />,
    { loggedInAs: adminUser },
  );
  await user.click(screen.getByRole('button', { name: 'Check all test cases' }));
  await waitFor(() => expect(screen.getByText('99')).toBeVisible());
  expect(screen.getByText('Actual output')).toBeVisible();
  expect(screen.getByLabelText('Expected output 1')).toHaveValue('0');
  expect(screen.getByText('Diagnostic text')).toBeVisible();
  await user.clear(screen.getByLabelText('Expected output 1'));
  await user.type(screen.getByLabelText('Expected output 1'), '42');
  expect(screen.queryByText('99')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check all test cases' })).toBeDisabled();
  await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
});
it('adds a manual case and saves inputs, outputs, and visibility with the revision', async () => {
  const user = userEvent.setup();
  vi.mocked(api.request).mockResolvedValue({ data: {} });
  const editStarter = vi.fn();
  renderWithProviders(
    <ReferenceReview draft={draft} dirty={false} disabled={false} onEditStarter={editStarter} />,
    { loggedInAs: adminUser },
  );
  await user.click(screen.getByRole('button', { name: 'Edit starter code' }));
  expect(editStarter).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: 'Add test case' }));
  await user.type(screen.getByLabelText('Input 11'), '10');
  await user.type(screen.getByLabelText('Expected output 11'), '10');
  expect(screen.getByRole('button', { name: 'Edit starter code' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Save test cases' }));
  await waitFor(() =>
    expect(api.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: '/ai/coding/5',
        method: 'put',
        data: expect.objectContaining({
          revision: 1,
          stage: 'tests',
          data: expect.arrayContaining([
            expect.objectContaining({ input: '10', expectedOutput: '10', isSample: false }),
          ]),
        }),
      }),
    ),
  );
});

it('asks AI about one failed case and keeps its correction advisory until the admin edits', async () => {
  const user = userEvent.setup();
  const execution = {
    index: 0,
    passed: false,
    status: 'Output mismatch',
    expectedOutput: '0',
    actualOutput: '99',
  };
  vi.mocked(api.request).mockImplementation(async (config: any) => {
    if (config.url.endsWith('/verify-reference'))
      throw {
        response: { data: { error: 'Test 1 failed', revision: 1, executions: [execution] } },
      };
    return {
      data: {
        revision: 1,
        index: 0,
        execution,
        diagnosis: {
          verdict: 'solution',
          confidence: 'high',
          explanation: 'The solution returns a constant rather than the input.',
          evidence: ['Input is 0 but the executed solution prints 99.'],
          suggestedAction: 'Return the input integer from the core function.',
          suggestedExpectedOutput: '0',
        },
      },
    };
  });
  renderWithProviders(<ReferenceReview draft={draft} dirty={false} disabled={false} />, {
    loggedInAs: adminUser,
  });
  await user.click(screen.getByRole('button', { name: 'Check all test cases' }));
  await user.click(await screen.findByRole('button', { name: 'Ask AI about test 1' }));
  expect(await screen.findByRole('region', { name: 'AI review for test 1' })).toHaveTextContent(
    'Likely solution issue',
  );
  expect(screen.getByLabelText('Expected output 1')).toHaveValue('0');
  expect(screen.queryByRole('button', { name: 'Save test cases' })).not.toBeInTheDocument();
  expect(api.request).toHaveBeenCalledWith(
    expect.objectContaining({ url: '/ai/coding/5/diagnose-case', data: { revision: 1, index: 0 } }),
  );
  expect(vi.mocked(api.request).mock.calls.every(([config]) => config.method !== 'put')).toBe(true);
  await user.type(screen.getByLabelText('Input 1'), '1');
  expect(screen.queryByRole('region', { name: 'AI review for test 1' })).not.toBeInTheDocument();
});
it('reviews failed cases sequentially instead of sending concurrent model requests', async () => {
  const user = userEvent.setup();
  const order: number[] = [];
  let active = 0,
    maximumActive = 0;
  const executions = [0, 1].map((index) => ({
    index,
    passed: false,
    status: 'Output mismatch',
    expectedOutput: String(index),
    actualOutput: '99',
  }));
  vi.mocked(api.request).mockImplementation(async (config: any) => {
    if (config.url.endsWith('/verify-reference'))
      throw { response: { data: { error: 'Two cases failed', revision: 1, executions } } };
    const index = config.data.index;
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push(index);
    await new Promise((resolve) => setTimeout(resolve, 15));
    active--;
    return {
      data: {
        revision: 1,
        index,
        execution: executions[index],
        diagnosis: {
          verdict: 'inconclusive',
          confidence: 'low',
          explanation: 'More review needed.',
          evidence: ['The outputs differ.'],
          suggestedAction: 'Review the function contract.',
          suggestedExpectedOutput: null,
        },
      },
    };
  });
  renderWithProviders(<ReferenceReview draft={draft} dirty={false} disabled={false} />, {
    loggedInAs: adminUser,
  });
  await user.click(screen.getByRole('button', { name: 'Check all test cases' }));
  await user.click(await screen.findByRole('button', { name: 'Ask AI for failed cases' }));
  await waitFor(() => expect(order).toEqual([0, 1]));
  await waitFor(() => expect(active).toBe(0));
  expect(maximumActive).toBe(1);
  expect(screen.getByRole('button', { name: 'Ask AI for failed cases' })).toBeEnabled();
});

it('keeps other case results while editing, saving to a new revision, and rerunning verification', async () => {
  const user = userEvent.setup();
  const cases = structuredClone((draft.content as any).testCases);
  const executions = cases.map((test: any, index: number) => ({
    index,
    passed: index !== 0,
    status: index === 0 ? 'Output mismatch' : 'Passed',
    input: test.input,
    expectedOutput: test.expectedOutput,
    actualOutput: index === 0 ? '99' : `actual-${index}`,
    details: '',
  }));
  let applySaved: (value: QuestionDraft) => void = () => {};
  let rejectRerun: (reason: unknown) => void = () => {};
  let verifyCount = 0;
  function Harness() {
    const [saved, setSaved] = useState(draft);
    applySaved = setSaved;
    return <ReferenceReview key={saved.revision} draft={saved} dirty={false} disabled={false} />;
  }
  vi.mocked(api.request).mockImplementation(async (config: any) => {
    if (config.url.endsWith('/verify-reference')) {
      if (++verifyCount === 1)
        throw { response: { data: { error: 'Test 1 failed', revision: 1, executions } } };
      return new Promise((_resolve, reject) => {
        rejectRerun = reject;
      });
    }
    const updated = {
      ...draft,
      revision: 2,
      referenceVerified: false,
      content: { ...draft.content, testCases: config.data.data },
    } as QuestionDraft;
    applySaved(updated);
    return { data: updated };
  });
  renderWithProviders(<Harness />, { loggedInAs: adminUser });
  await user.click(screen.getByRole('button', { name: 'Check all test cases' }));
  await waitFor(() => expect(screen.getByText('99')).toBeVisible());
  await user.clear(screen.getByLabelText('Expected output 1'));
  await user.type(screen.getByLabelText('Expected output 1'), '42');
  expect(screen.getByText('Test 1').closest('summary')).toHaveTextContent('Needs verification');
  expect(screen.getByText('Test 2').closest('summary')).toHaveTextContent('Passed');
  expect(screen.getByRole('status')).toHaveTextContent('9 / 10 passed · 1 needs verification');
  await user.click(screen.getByRole('button', { name: 'Save test cases' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Save test cases' })).not.toBeInTheDocument(),
  );
  expect(screen.getByText('Test 2').closest('summary')).toHaveTextContent('Passed');
  expect(screen.getByText('Test 1').closest('summary')).toHaveTextContent('Needs verification');
  await user.click(screen.getByText('Test 2').closest('summary')!);
  expect(screen.getByText('actual-1')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Check all test cases' }));
  expect(screen.getByText('Test 2').closest('summary')).toHaveTextContent('Passed');
  expect(screen.getByText('actual-1')).toBeVisible();
  rejectRerun({
    response: {
      data: {
        error: 'Test 1 still failed',
        revision: 2,
        executions: executions.map((result: any) =>
          result.index === 0 ? { ...result, expectedOutput: '42', actualOutput: '98' } : result,
        ),
      },
    },
  });
  await waitFor(() => expect(screen.getByText('98')).toBeVisible());
  expect(screen.getByText('Test 2').closest('summary')).toHaveTextContent('Passed');
});
it('preserves stored successful reports through a case save, but hides them after code changes', async () => {
  const user = userEvent.setup();
  const executions = (draft.content as any).testCases.map((test: any, index: number) => ({
    index,
    passed: true,
    status: 'Passed',
    actualOutput: `stored-${index}`,
    expectedOutput: test.expectedOutput,
  }));
  let changeCode: () => void = () => {};
  let saveDraft: (value: QuestionDraft) => void = () => {};
  const initial = {
    ...draft,
    referenceVerified: true,
    referenceVerification: { executions },
  } as QuestionDraft;
  function Harness() {
    const [saved, setSaved] = useState(initial);
    saveDraft = setSaved;
    changeCode = () =>
      setSaved((old) => ({
        ...old,
        revision: old.revision + 1,
        referenceVerified: false,
        content: {
          ...old.content,
          referenceSolution: { languageId: 71, code: 'changed solution' },
        } as QuestionDraft['content'],
      }));
    return (
      <>
        <ReferenceReview key={saved.revision} draft={saved} dirty={false} disabled={false} />
        <button onClick={() => changeCode()}>Change saved code</button>
      </>
    );
  }
  vi.mocked(api.request).mockImplementation(async (config: any) => {
    const updated = {
      ...initial,
      revision: 2,
      referenceVerified: false,
      content: { ...initial.content, testCases: config.data.data },
    } as QuestionDraft;
    saveDraft(updated);
    return { data: updated };
  });
  renderWithProviders(<Harness />, { loggedInAs: adminUser });
  await user.click(screen.getByText('Test 1').closest('summary')!);
  await user.type(screen.getByLabelText('Expected output 1'), '9');
  await user.click(screen.getByRole('button', { name: 'Save test cases' }));
  await waitFor(() =>
    expect(screen.getByText('Test 1').closest('summary')).toHaveTextContent('Needs verification'),
  );
  expect(screen.getByText('Test 2').closest('summary')).toHaveTextContent('Passed');
  await user.click(screen.getByRole('button', { name: 'Change saved code' }));
  expect(screen.getByText('Test 2').closest('summary')).not.toHaveTextContent('Passed');
  expect(screen.queryByText('stored-1')).not.toBeInTheDocument();
});
it('keeps remaining case results aligned when adding or removing another case', async () => {
  const user = userEvent.setup();
  const executions = (draft.content as any).testCases.map((test: any, index: number) => ({
    index,
    passed: true,
    status: 'Passed',
    actualOutput: `aligned-${index}`,
    expectedOutput: test.expectedOutput,
  }));
  renderWithProviders(
    <ReferenceReview
      draft={
        {
          ...draft,
          referenceVerified: true,
          referenceVerification: { executions },
        } as QuestionDraft
      }
      dirty={false}
      disabled={false}
    />,
    { loggedInAs: adminUser },
  );
  await user.click(screen.getByRole('button', { name: 'Add test case' }));
  expect(screen.getByText('Test 2').closest('summary')).toHaveTextContent('Passed');
  expect(screen.getByText('Test 11').closest('summary')).toHaveTextContent('Needs verification');
  await user.click(screen.getByText('Test 1').closest('summary')!);
  await user.click(screen.getByRole('button', { name: 'Remove test case 1' }));
  await user.click(screen.getByText('Test 1').closest('summary')!);
  expect(screen.getByText('aligned-1')).toBeVisible();
  expect(
    within(screen.getByText('Test 1').closest('details')!).getByLabelText('Input 1'),
  ).toHaveValue('1');
});
