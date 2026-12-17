import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CodeReplay from './CodeReplay';
vi.mock('../../services/api', () => ({
  default: {
    get: async () => ({
      data: {
        after: null,
        items: [
          { ms: 1000, languageId: 62, label: 'Saved draft', code: 'first' },
          { ms: 2000, languageId: 62, label: 'Submitted', code: 'final' },
        ],
      },
    }),
  },
}));
it('loads on demand and seeks to submitted code', async () => {
  render(<CodeReplay id={8} />);
  fireEvent.click(screen.getByText('Open replay'));
  expect(await screen.findByText('first')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Revision'), { target: { value: '1' } });
  expect(screen.getByText('final')).toBeTruthy();
});
