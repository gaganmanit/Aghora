import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { QuotesEndingThisWeek } from './FollowUpsPage';

// Pass 7, 2.3: the follow-up queue shows how many sent quotations lapse this week.
it('shows how many sent quotations end this week', () => {
  render(<QuotesEndingThisWeek count={2} />);
  expect(screen.getByRole('status').textContent).toBe('Quotes ending this week: 2. Call these clients before the quotations lapse.');
});

it('says nothing when none end this week', () => {
  const { container } = render(<QuotesEndingThisWeek count={0} />);
  expect(container.textContent).toBe('');
});
