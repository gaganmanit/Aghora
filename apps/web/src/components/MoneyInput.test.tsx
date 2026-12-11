import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MoneyInput } from './MoneyInput';

describe('MoneyInput', () => {
  it('emits integer paise for Indian-grouped rupees', async () => {
    const onChange = vi.fn();
    render(<MoneyInput value={null} onChange={onChange} aria-label="Amount" />);
    await userEvent.type(screen.getByLabelText('Amount'), '1,23,456.78');
    expect(onChange).toHaveBeenLastCalledWith(12345678);
  });

  it('emits null when cleared and shows rupees for a paise value', async () => {
    const onChange = vi.fn();
    render(<MoneyInput value={12345678} onChange={onChange} aria-label="Amount" />);
    const input = screen.getByLabelText<HTMLInputElement>('Amount');
    expect(input.value).toBe('123456.78');
    await userEvent.clear(input);
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});
