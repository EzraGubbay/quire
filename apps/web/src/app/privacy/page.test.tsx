import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import PrivacyPage, { dynamic } from './page';

describe('privacy page', () => {
  it('is static, so it renders nothing from a signed-out request', () => {
    expect(dynamic).toBe('force-static');
  });

  it('covers each topic', () => {
    render(<PrivacyPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy' })).toBeInTheDocument();
    for (const name of [
      'What Quire stores',
      'Who can see it',
      'Your AI provider',
      'Other services',
      'Limits',
      'Deleting and backups',
    ])
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
  });

  it('states the operator access and the backup retention', () => {
    const { container } = render(<PrivacyPage />);
    expect(container).toHaveTextContent('direct access to the database and files');
    expect(container).toHaveTextContent('deleted after 14 days');
    expect(container).toHaveTextContent('for up to one year, then deletes them permanently');
  });
});
