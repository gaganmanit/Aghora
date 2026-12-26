import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { LostDialog } from './LeadDetailPage';
import { WhyWeLost } from './LostReasons';

// Pass 8, 2.2: a lost lead or declined quotation names its reason from the list.
it('lost dialog needs a reason', async () => {
  const onConfirm = vi.fn();
  renderWithQuery(<LostDialog pending={false} error={null} blocked={false} onClose={() => {}} onConfirm={onConfirm} />);
  const dialog = await screen.findByRole('dialog', { name: 'Mark this lead lost?' });
  const confirm = within(dialog).getByRole('button', { name: 'Mark lost' });
  expect(confirm).toHaveProperty('disabled', true);
  await userEvent.click(within(dialog).getByRole('radio', { name: 'Price' }));
  expect(confirm).toHaveProperty('disabled', false);
  await userEvent.click(confirm);
  expect(onConfirm).toHaveBeenLastCalledWith({ reasonCode: 'price', reason: undefined });

  // "Other" needs the note.
  await userEvent.click(within(dialog).getByRole('radio', { name: 'Other' }));
  expect(confirm).toHaveProperty('disabled', true);
  await userEvent.type(within(dialog).getByLabelText('Note'), 'Bought a ready flat');
  await userEvent.click(confirm);
  expect(onConfirm).toHaveBeenLastCalledWith({ reasonCode: 'other', reason: 'Bought a ready flat' });
  expectEachMessageOnce(document.body);
});

it('why we lost lists each reason, older rows as not given', () => {
  renderWithQuery(<WhyWeLost counts={{ price: 2, no_response: 1, not_given: 3 }} />);
  const box = screen.getByRole('region', { name: 'Why we lost, last 90 days' });
  expect(within(box).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Not given3', 'Price2', 'No response1']);
});

it('why we lost says when nothing was lost', () => {
  renderWithQuery(<WhyWeLost counts={{}} />);
  expect(screen.getByText('No lead lost or quotation declined in the last 90 days.')).toBeTruthy();
});
