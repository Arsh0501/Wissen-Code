import { beforeEach, expect, it, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import * as api from '../../services/api';
import { renderWithProviders, adminUser, candidateUser } from '../../test/test-utils';
import SubmissionsViewer from './SubmissionsViewer';

const results = {
  assessment: { id: 7, name: 'Assessment results', timeLimitMinutes: 60, passingScore: 60 },
  candidates: ['Pending Candidate', 'Completed Candidate', 'Active Candidate'].map(
    (name, index) => ({
      name,
      sessionId: 10 + index,
      candidateUserId: 20 + index,
      status: 'completed',
      isProvisional: index !== 1,
      startedAt: '2026-12-01T10:00:00Z',
      submittedAt: '2026-12-01T11:00:00Z',
      totalQuestions: 2,
      attemptedQuestions: 2,
      marksObtained: index === 1 ? 2 : 0,
      totalMarks: 2,
      overallScore: index === 1 ? 100 : 0,
      passed: index === 1,
      session: {
        startedAt: '2026-12-01T10:00:00Z',
        finishedAt: '2026-12-01T11:00:00Z',
        gradingStatus: ['pending', 'completed', 'grading'][index],
      },
    }),
  ),
  stats: {
    candidatesStarted: 3,
    candidatesCompleted: 3,
    inProgress: 0,
    averageScore: 100,
    passRate: 100,
    highestScore: 100,
  },
} as api.AssessmentSubmissionsResponse;

beforeEach(() => {
  vi.spyOn(api, 'getAssessmentSubmissions').mockResolvedValue(results);
  vi.spyOn(api, 'getAssessmentRestarts').mockResolvedValue([]);
  vi.spyOn(api, 'evaluateAssessment').mockResolvedValue({
    requested: 3,
    queued: 1,
    alreadyQueued: 0,
    alreadyGrading: 1,
    completed: 1,
    notSubmitted: 0,
  });
});
function renderResults(user: any = adminUser) {
  return renderWithProviders(
    <Routes>
      <Route path="/admin/assessments/:assessmentId/results" element={<SubmissionsViewer />} />
      <Route path="/" element={<p>Candidate dashboard</p>} />
    </Routes>,
    { loggedInAs: user, initialEntries: ['/admin/assessments/7/results'] },
  );
}

it('requires confirmation before requesting assessment-wide evaluation and displays the queue summary', async () => {
  const user = userEvent.setup();
  renderResults();
  await screen.findByText('Pending Candidate');
  await user.click(screen.getByRole('button', { name: 'Evaluate assessment' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Evaluate assessment?' });
  expect(api.evaluateAssessment).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('button', { name: 'Request evaluation' }));
  await waitFor(() => expect(api.evaluateAssessment).toHaveBeenCalledWith(7, undefined));
  expect(await screen.findByRole('status')).toHaveTextContent('1 queued for evaluation');
  expect(api.getAssessmentSubmissions).toHaveBeenCalledTimes(2);
});

it('evaluates only the chosen candidate and disables completed and running attempts', async () => {
  const user = userEvent.setup();
  renderResults();
  const pending = (await screen.findByText('Pending Candidate')).closest('tr')!;
  const completed = screen.getByText('Completed Candidate').closest('tr')!;
  const running = screen.getByText('Active Candidate').closest('tr')!;
  expect(within(completed).getByRole('button', { name: 'Evaluate candidate' })).toBeDisabled();
  expect(within(running).getByRole('button', { name: 'Evaluate candidate' })).toBeDisabled();
  await user.click(within(pending).getByRole('button', { name: 'Evaluate candidate' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Evaluate candidate?' });
  expect(dialog).toHaveTextContent('Pending Candidate');
  await user.click(within(dialog).getByRole('button', { name: 'Request evaluation' }));
  await waitFor(() => expect(api.evaluateAssessment).toHaveBeenCalledWith(7, 10));
});

it('does not expose evaluation controls to candidates or interviewers', async () => {
  const candidate = renderResults(candidateUser);
  await screen.findByText('Candidate dashboard');
  expect(screen.queryByRole('button', { name: /Evaluate/ })).not.toBeInTheDocument();
  candidate.unmount();
  renderResults({ ...adminUser, role: 'interviewer' });
  await screen.findByText('Pending Candidate');
  expect(screen.queryByRole('button', { name: /Evaluate/ })).not.toBeInTheDocument();
  expect(api.evaluateAssessment).not.toHaveBeenCalled();
});

it('shows a failed evaluation request without claiming it was queued', async () => {
  vi.mocked(api.evaluateAssessment).mockRejectedValue(new Error('Queue unavailable'));
  const user = userEvent.setup();
  renderResults();
  await screen.findByText('Pending Candidate');
  await user.click(screen.getByRole('button', { name: 'Evaluate assessment' }));
  await user.click(screen.getByRole('button', { name: 'Request evaluation' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Queue unavailable');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Evaluate assessment' })).toBeEnabled();
});
