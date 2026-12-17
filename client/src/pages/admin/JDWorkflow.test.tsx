import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import JDWorkflow from './JDWorkflow';
import type { AssessmentInput } from '../../types';
import api from '../../services/api';
vi.mock('../../services/api', () => ({
  default: { get: vi.fn(async () => ({ data: [] })), post: vi.fn() },
  apiError: () => 'Request error',
}));
it('offers generation with an empty bank, then blocks approval for a failed item', async () => {
  const row = { type: 'mcq', skill: 'java', difficulty: 'medium', minutes: 2 };
  const mock = {
    id: 'a',
    status: 'failed',
    input: { role: 'Backend', skills: ['java'], language: 62, minutes: 2, items: [row] },
    output: { items: [{ ...row, status: 'failed', error: 'Review failed', attempts: 4 }] },
  };
  vi.mocked(api.post).mockResolvedValueOnce({ data: mock });
  render(
    <MemoryRouter>
      <JDWorkflow
        onReview={() => {}}
        role="Backend"
        skills="java"
        minutes={2}
        bank={[]}
        busy={false}
        form={{} as AssessmentInput}
      />
    </MemoryRouter>,
  );
  const modes = screen.getByLabelText('Question source');
  fireEvent.change(modes, { target: { value: 'bank' } });
  expect(screen.getByText(/No questions fit/)).toBeTruthy();
  fireEvent.change(modes, { target: { value: 'hybrid' } });
  fireEvent.click(screen.getByRole('button', { name: /Generate and verify/ }));
  await waitFor(() =>
    expect(api.post).toHaveBeenCalledWith(
      '/jd-plans',
      expect.objectContaining({ mode: 'hybrid', items: [row] }),
    ),
  );
  expect(await screen.findByText('Review failed')).toBeTruthy();
  expect(screen.queryByText('Approve and create draft')).toBeNull();
  expect(screen.getByText('Retry')).toBeTruthy();
});
