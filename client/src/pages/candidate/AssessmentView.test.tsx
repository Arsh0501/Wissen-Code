import { beforeEach, it, expect, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import * as services from '../../services/api';
import api from '../../services/api';
import AssessmentView from './AssessmentView';
import { useTabSwitchDetection } from '../../hooks/useTabSwitchDetection';
import { renderWithProviders, candidateUser } from '../../test/test-utils';
vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Code editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('../../hooks/useTabSwitchDetection', () => ({
  useTabSwitchDetection: vi.fn(),
}));

it('refreshes the guest profile after submission without replacing its login tokens', async () => {
  let guest = true;
  vi.mocked(api.get).mockImplementation(async () => ({
    data: { user: { ...candidateUser, guest } },
  }));
  vi.mocked(services.getSessionStatus).mockResolvedValue({ ...session, exists: true } as any);
  vi.mocked(services.finishSession).mockImplementation(async () => {
    guest = false;
    return {};
  });
  localStorage.setItem('wissen-refresh-token', 'original-refresh');
  renderWithProviders(
    <Routes>
      <Route path="/exam/:assessmentId" element={<AssessmentView />} />
    </Routes>,
    {
      loggedInAs: { ...candidateUser, guest: true } as any,
      initialEntries: ['/exam/1'],
    },
  );
  const user = userEvent.setup();
  await screen.findByLabelText('Code editor');
  await user.click(screen.getByRole('button', { name: 'Submit Test' }));
  await user.click(screen.getByRole('button', { name: 'Confirm Submit' }));
  await screen.findByText('Assessment Submitted');
  await waitFor(() => expect(JSON.parse(localStorage.getItem('wissen-user')!).guest).toBe(false));
  expect(localStorage.getItem('wissen-token')).toBe('test-token');
  expect(localStorage.getItem('wissen-refresh-token')).toBe('original-refresh');
});

it('waits for Confirm to save before advancing and opens submit review after all answers', async () => {
  vi.mocked(services.getAssessment).mockResolvedValue({
    ...assessment,
    questions: [1, 2].map((id) => ({
      id,
      questionId: id,
      marks: 10,
      question: { ...question, id, title: `Question ${id}` },
    })),
  } as any);
  vi.mocked(services.getSessionStatus).mockResolvedValue({ ...session, exists: true } as any);
  let finishSave!: () => void;
  vi.mocked(services.saveAllDrafts).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  const user = userEvent.setup();
  renderExam();
  const editor = await screen.findByLabelText('Code editor');
  await user.clear(editor);
  await user.type(editor, 'print(6)');
  expect(screen.queryByText('Changes saved')).not.toBeInTheDocument();
  expect(screen.queryByText('Changes save automatically')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() =>
    expect(services.saveAllDrafts).toHaveBeenCalledWith(
      10,
      expect.arrayContaining([
        expect.objectContaining({ questionId: 1, code: 'print(6)', isAnswered: true }),
      ]),
    ),
  );
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Question 1' })).toBeVisible();
  finishSave();
  await screen.findByRole('heading', { name: 'Question 2' });
  await user.click(screen.getByRole('button', { name: /^Save$/ }));
  expect(await screen.findByRole('dialog', { name: 'Review & Submit' })).toBeVisible();
  expect(services.finishSession).not.toHaveBeenCalled();
});

it('retains the answer and stays on the question if Confirm cannot save', async () => {
  vi.mocked(services.getSessionStatus).mockResolvedValue({ ...session, exists: true } as any);
  vi.mocked(services.saveAllDrafts).mockRejectedValueOnce(new Error('Network interrupted'));
  const user = userEvent.setup();
  renderExam();
  await screen.findByLabelText('Code editor');
  await user.click(screen.getByRole('button', { name: /^Save$/ }));
  expect(
    (await screen.findByText('Network interrupted')).closest('[role="alert"]'),
  ).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Code editor')).toHaveValue('print(1)');
  await user.click(screen.getByRole('button', { name: /^Save$/ }));
  expect(await screen.findByRole('dialog', { name: 'Review & Submit' })).toBeVisible();
});
const question = {
  id: 1,
  title: 'Sum numbers',
  statement: 'Read integers and add them.',
  difficulty: 'easy',
  tags: '[]',
  starterCodes: [{ languageId: 71, languageName: 'Python', code: 'print(1)' }],
  testCases: [],
};
const assessment = {
  id: 1,
  name: 'Candidate test',
  description: 'A sample coding test',
  instructions: 'Read carefully before starting.',
  questions: [{ id: 1, questionId: 1, marks: 10, question }],
  timeLimitMinutes: 1,
  passingScore: 50,
  allowedLanguages: '[71]',
  showResults: true,
};
const session = {
  sessionId: 10,
  startedAt: new Date().toISOString(),
  remainingSeconds: 60,
  isFinished: false,
  drafts: [],
  tabSwitchCount: 0,
  tabSwitchLimit: 3,
};
function renderExam() {
  return renderWithProviders(
    <Routes>
      <Route path="/exam/:assessmentId" element={<AssessmentView />} />
    </Routes>,
    { loggedInAs: candidateUser, initialEntries: ['/exam/1'] },
  );
}
beforeEach(() => {
  vi.spyOn(services, 'getAssessment').mockResolvedValue(assessment as any);
  vi.spyOn(services, 'getSessionStatus').mockResolvedValue({ exists: false });
  vi.spyOn(services, 'startSession').mockResolvedValue(session as any);
  vi.spyOn(services, 'saveAllDrafts').mockResolvedValue(undefined);
  vi.spyOn(services, 'saveDraft').mockResolvedValue(undefined);
  vi.spyOn(services, 'finishSession').mockResolvedValue({});
});
it('shows instructions, starts only on click and does not claim success after a submission failure', async () => {
  const user = userEvent.setup();
  renderExam();
  expect(await screen.findByText('Read carefully before starting.')).toBeInTheDocument();
  expect(services.startSession).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Start Assessment' }));
  await screen.findByLabelText('Code editor');
  expect(useTabSwitchDetection).toHaveBeenLastCalledWith(true, expect.any(Function));
  await user.click(screen.getByRole('button', { name: 'Submit Test' }));
  vi.mocked(services.saveAllDrafts).mockRejectedValueOnce({
    response: { data: { error: 'Network interrupted' } },
  });
  await user.click(
    screen.getByRole('button', {
      name: /confirm.*submit|submit.*assessment|confirm submission/i,
    }),
  );
  expect(await screen.findByText('Submission not confirmed')).toBeInTheDocument();
  expect(
    screen.queryByText('Your assessment submission has been confirmed.'),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Retry submission' }));
  expect(await screen.findByText('Assessment Submitted')).toBeInTheDocument();
});
it('renders an explicit expired assessment state', async () => {
  vi.mocked(services.getAssessment).mockRejectedValue({
    response: {
      status: 403,
      data: { availability: 'closed', error: 'This assessment has closed' },
    },
  });
  renderExam();
  expect(await screen.findByText('Assessment expired')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start Assessment' })).not.toBeInTheDocument();
});
it('renders an empty assessment without starting a session', async () => {
  vi.mocked(services.getAssessment).mockResolvedValue({
    ...assessment,
    questions: [],
  } as any);
  renderExam();
  expect(await screen.findByText('No questions available')).toBeInTheDocument();
  expect(services.startSession).not.toHaveBeenCalled();
});
it('keeps counting down and auto-submits while reviewing answers', async () => {
  vi.mocked(services.getSessionStatus).mockResolvedValue({
    ...session,
    exists: true,
    remainingSeconds: 2,
  } as any);
  const user = userEvent.setup();
  renderExam();
  await screen.findByLabelText('Code editor');
  await user.click(screen.getByRole('button', { name: 'Submit Test' }));
  await waitFor(() => expect(services.finishSession).toHaveBeenCalledWith(10), {
    timeout: 4000,
  });
  expect(await screen.findByText('Assessment Submitted')).toBeInTheDocument();
});

it('shows the completed state when resuming a finished attempt', async () => {
  vi.mocked(services.getSessionStatus).mockResolvedValue({
    ...session,
    exists: true,
    isFinished: true,
    remainingSeconds: 0,
  } as any);
  renderExam();
  expect(await screen.findByText('Assessment completed')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start Assessment' })).not.toBeInTheDocument();
});

it('filters question overview by status and navigates using original question numbers', async () => {
  vi.mocked(services.getAssessment).mockResolvedValue({
    ...assessment,
    questions: [1, 2, 3].map((id) => ({
      id,
      questionId: id,
      marks: 10,
      question: { ...question, id, title: `Question ${id}` },
    })),
  } as any);
  vi.mocked(services.getSessionStatus).mockResolvedValue({
    ...session,
    exists: true,
    drafts: [1, 2].map((questionId) => ({
      questionId,
      languageId: 71,
      languageName: 'Python',
      code: 'print(1)',
      isAnswered: true,
      isFlagged: questionId === 2,
    })),
  } as any);
  const user = userEvent.setup();
  renderExam();
  await screen.findByLabelText('Code editor');
  await user.click(screen.getByRole('button', { name: 'Open question overview' }));
  let overview = screen.getByRole('complementary', { name: 'Question overview' });
  expect(within(overview).getByRole('button', { name: 'All questions (3)' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.click(within(overview).getByRole('button', { name: 'Flagged (1)' }));
  expect(within(overview).getByRole('button', { name: 'Open question 2' })).toBeVisible();
  expect(
    within(overview).queryByRole('button', { name: 'Open question 1' }),
  ).not.toBeInTheDocument();
  expect(
    within(overview).queryByRole('button', { name: 'Open question 3' }),
  ).not.toBeInTheDocument();
  await user.click(within(overview).getByRole('button', { name: 'Open question 2' }));
  expect(screen.getByRole('heading', { name: 'Question 2' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Open question overview' }));
  overview = screen.getByRole('complementary', { name: 'Question overview' });
  await user.click(within(overview).getByRole('button', { name: 'Answered (2)' }));
  expect(within(overview).getAllByRole('button', { name: /Open question/ })).toHaveLength(2);
  await user.click(within(overview).getByRole('button', { name: 'Unanswered (1)' }));
  expect(within(overview).getByRole('button', { name: 'Open question 3' })).toBeVisible();
  expect(
    within(overview).queryByRole('button', { name: 'Open question 2' }),
  ).not.toBeInTheDocument();
  await user.click(within(overview).getByRole('button', { name: 'All questions (3)' }));
  expect(within(overview).getAllByRole('button', { name: /Open question/ })).toHaveLength(3);
});
it('shows an empty state when an overview filter has no matching questions', async () => {
  vi.mocked(services.getSessionStatus).mockResolvedValue({ ...session, exists: true } as any);
  const user = userEvent.setup();
  renderExam();
  await screen.findByLabelText('Code editor');
  await user.click(screen.getByRole('button', { name: 'Open question overview' }));
  const overview = screen.getByRole('complementary', { name: 'Question overview' });
  await user.click(within(overview).getByRole('button', { name: 'Flagged (0)' }));
  expect(within(overview).getByRole('status')).toHaveTextContent('No flagged questions.');
});

it('warns on the first two tab switches and submits on the third', async () => {
  vi.mocked(services.getSessionStatus).mockResolvedValue({
    ...session,
    exists: true,
    remainingSeconds: 1800,
  } as any);
  vi.spyOn(services, 'recordTabSwitch').mockImplementation(
    async () => ({ count: 1, autoSubmitted: false }) as any,
  );
  renderExam();
  await screen.findByLabelText('Code editor');
  for (let count = 1; count <= 3; count++) {
    vi.mocked(services.recordTabSwitch).mockResolvedValueOnce({
      count,
      autoSubmitted: count === 3,
    } as any);
    const calls = vi.mocked(useTabSwitchDetection).mock.calls;
    const callback = calls[calls.length - 1][1];
    await act(async () => {
      callback({ leftAt: new Date(), durationMs: 1000 });
    });
    if (count < 3) {
      expect(
        await screen.findByRole('alertdialog', { name: 'You left the test window' }),
      ).toBeVisible();
      expect(services.finishSession).not.toHaveBeenCalled();
    }
  }
  await waitFor(() => expect(services.finishSession).toHaveBeenCalledWith(10));
  expect(await screen.findByText('Test Auto-Submitted')).toBeInTheDocument();
  expect(services.recordTabSwitch).toHaveBeenCalledTimes(3);
});

it('shows function hints and restores edits when switching languages', async () => {
  const user = userEvent.setup();
  const starters = [
    {
      languageId: 71,
      languageName: 'Python',
      code: 'def solve(x): pass',
      hint: 'Return an integer.',
    },
    { languageId: 62, languageName: 'Java', code: 'static int solve(int x) { return 0; }' },
  ];
  vi.mocked(services.getAssessment).mockResolvedValue({
    ...assessment,
    allowedLanguages: '[71,62]',
    questions: [
      {
        ...assessment.questions[0],
        question: { ...question, questionType: 'coding', starterCodes: starters },
      },
    ],
  } as any);
  vi.mocked(services.getSessionStatus).mockResolvedValue({ ...session, exists: true } as any);
  renderExam();
  const editor = await screen.findByLabelText('Code editor');
  expect(editor).toHaveValue(starters[0].code);
  expect(screen.getByText('Return an integer.')).toBeInTheDocument();
  await user.clear(editor);
  await user.type(editor, 'def solve(x): return x');
  const select = screen.getByLabelText('Programming language');
  await user.selectOptions(select, '62');
  expect(editor).toHaveValue(starters[1].code);
  await user.selectOptions(select, '71');
  expect(editor).toHaveValue('def solve(x): return x');
});
