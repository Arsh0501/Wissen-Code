import { beforeEach, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import * as api from '../../services/api';
import { renderWithProviders } from '../../test/test-utils';
import InvitePage from './InvitePage';

beforeEach(() => {
  vi.spyOn(api, 'getPublicInvite').mockResolvedValue({
    canJoin: true,
    assessment: {
      name: 'Invited assessment',
      timeLimitMinutes: 30,
      passingScore: 60,
      questionCount: 2,
    },
  } as any);
});

const renderInvite = () =>
  renderWithProviders(
    <Routes>
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/exam/:id" element={<p>Assessment entry</p>} />
    </Routes>,
    { initialEntries: ['/invite/personal-invite'] },
  );

it('creates credentials and preserves the issued refresh token for future access', async () => {
  const join = vi.spyOn(api, 'joinInvite').mockResolvedValue({
    token: 'issued-token',
    refreshToken: 'issued-refresh',
    assessmentId: 20,
    user: {
      id: 72,
      name: 'New candidate',
      email: 'new@example.test',
      role: 'candidate',
      guest: false,
    },
  });
  renderInvite();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Continue' }));
  await user.type(await screen.findByLabelText('Full name'), 'New candidate');
  await user.type(screen.getByLabelText('Email'), 'new@example.test');
  await user.type(screen.getByLabelText('Password'), 'Candidate@123');
  await user.type(screen.getByLabelText('Confirm password'), 'Candidate@123');
  await user.click(screen.getByRole('button', { name: 'Continue to test' }));
  await screen.findByText('Assessment entry');
  expect(join).toHaveBeenCalledWith('personal-invite', {
    name: 'New candidate',
    email: 'new@example.test',
    password: 'Candidate@123',
  });
  expect(localStorage.getItem('wissen-refresh-token')).toBe('issued-refresh');
});

it('blocks mismatched passwords without requesting an account or session', async () => {
  const join = vi.spyOn(api, 'joinInvite');
  renderInvite();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Continue' }));
  await user.type(await screen.findByLabelText('Full name'), 'New candidate');
  await user.type(screen.getByLabelText('Email'), 'new@example.test');
  await user.type(screen.getByLabelText('Password'), 'Candidate@123');
  await user.type(screen.getByLabelText('Confirm password'), 'Different@123');
  await user.click(screen.getByRole('button', { name: 'Continue to test' }));
  await waitFor(() => expect(screen.getByText('Passwords do not match.')).toBeVisible());
  expect(join).not.toHaveBeenCalled();
});

it('welcomes a named invitee before showing the existing form without creating a session', async () => {
  const join = vi.spyOn(api, 'joinInvite');
  vi.mocked(api.getPublicInvite).mockResolvedValue({
    canJoin: true,
    label: 'Alex Patel <alex@example.test>',
    assessment: {
      name: 'Invited assessment',
      timeLimitMinutes: 30,
      passingScore: 60,
      questionCount: 2,
    },
  } as any);
  renderInvite();
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { name: 'Welcome, Alex Patel.' })).toBeVisible();
  expect(screen.queryByLabelText('Full name')).not.toBeInTheDocument();
  expect(screen.queryByText('alex@example.test')).not.toBeInTheDocument();
  expect(screen.getByText('Thank you for showing interest in this role.')).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'Instructions' })).not.toBeInTheDocument();
  expect(screen.queryByText('Duration')).not.toBeInTheDocument();
  expect(screen.queryByText('Invited assessment')).not.toBeInTheDocument();
  expect(screen.queryByText('Assessment invitation')).not.toBeInTheDocument();
  expect(screen.queryByText('Pastes are recorded')).not.toBeInTheDocument();
  expect(screen.getByText('Continuing won’t start the assessment timer.')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByRole('heading', { name: 'Welcome, Alex.' })).toBeVisible();
  expect(screen.queryByLabelText('Full name')).not.toBeInTheDocument();
  expect(join).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Back to welcome' }));
  expect(screen.getByRole('heading', { name: 'Welcome, Alex Patel.' })).toBeVisible();
});
it('uses a complete generic welcome for links without a recipient name', async () => {
  vi.mocked(api.getPublicInvite).mockResolvedValue({
    canJoin: true,
    label: 'Engineering applicants',
    assessment: {
      name: 'Invited assessment',
      timeLimitMinutes: 30,
      passingScore: 60,
      questionCount: 2,
    },
  } as any);
  renderInvite();
  expect(await screen.findByRole('heading', { name: 'Welcome to your assessment.' })).toBeVisible();
  expect(screen.queryByText('Engineering applicants')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
});
it('keeps expired invitations blocked before the welcome and entry form', async () => {
  vi.mocked(api.getPublicInvite).mockResolvedValue({
    canJoin: false,
    problem: 'This invitation has expired.',
    assessment: {
      name: 'Invited assessment',
      timeLimitMinutes: 30,
      passingScore: 60,
      questionCount: 2,
    },
  } as any);
  renderInvite();
  expect(await screen.findByText('This invitation has expired.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Full name')).not.toBeInTheDocument();
});

it('shows the invited name as text and submits it while other fields remain editable', async () => {
  const user = userEvent.setup();
  vi.mocked(api.getPublicInvite).mockResolvedValue({
    canJoin: true,
    label: 'Alex Patel <alex@example.test>',
    assessment: {
      name: 'Invited assessment',
      timeLimitMinutes: 30,
      passingScore: 60,
      questionCount: 2,
    },
  } as any);
  const join = vi.spyOn(api, 'joinInvite').mockResolvedValue({
    token: 'issued-token',
    refreshToken: 'issued-refresh',
    assessmentId: 20,
    user: {
      id: 72,
      name: 'Alex Patel',
      email: 'alex@example.test',
      role: 'candidate',
      guest: false,
    },
  });
  renderInvite();
  await user.click(await screen.findByRole('button', { name: 'Continue' }));
  expect(screen.getByRole('heading', { name: 'Welcome, Alex.' })).toBeVisible();
  expect(screen.queryByText('Full name')).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Full name' })).not.toBeInTheDocument();
  await user.type(screen.getByLabelText('Email'), 'alex@example.test');
  await user.type(screen.getByLabelText('Password'), 'Candidate@123');
  await user.type(screen.getByLabelText('Confirm password'), 'Candidate@123');
  await user.click(screen.getByRole('button', { name: 'Continue to test' }));
  await screen.findByText('Assessment entry');
  expect(join).toHaveBeenCalledWith('personal-invite', {
    name: 'Alex Patel',
    email: 'alex@example.test',
    password: 'Candidate@123',
  });
});
