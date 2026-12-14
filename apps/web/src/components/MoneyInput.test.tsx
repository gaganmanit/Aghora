import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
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

  it('emits NaN for invalid text so the form can block submit, and keeps the text on blur', async () => {
    const onChange = vi.fn();
    function Stateful() {
      const [v, setV] = useState<number | null>(500);
      return <MoneyInput value={v} onChange={(x) => (onChange(x), setV(x))} aria-label="Amount" />;
    }
    render(<Stateful />);
    const input = screen.getByLabelText<HTMLInputElement>('Amount');
    await userEvent.clear(input);
    await userEvent.type(input, '12a');
    expect(onChange.mock.lastCall?.[0]).toBeNaN();
    await userEvent.tab();
    expect(input.value).toBe('12a');
  });

  it('re-syncs its text when value changes from outside (form reset)', () => {
    const { rerender } = render(<MoneyInput value={500} onChange={() => {}} aria-label="Amount" />);
    rerender(<MoneyInput value={12345} onChange={() => {}} aria-label="Amount" />);
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('123.45');
  });

  it('shows the reset value after react-hook-form reset()', async () => {
    let doReset: () => void = () => {};
    function Harness() {
      const { watch, setValue, reset } = useForm<{ a: number | null }>({ defaultValues: { a: 100 } });
      doReset = () => reset({ a: 250 });
      return <MoneyInput value={watch('a')} onChange={(v) => setValue('a', v)} aria-label="Amount" />;
    }
    render(<Harness />);
    await userEvent.type(screen.getByLabelText('Amount'), '9');
    act(() => doReset());
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('2.50');
  });

  it('tidies a valid amount on blur', async () => {
    render(<MoneyInput value={null} onChange={() => {}} aria-label="Amount" />);
    // value stays null (parent ignores changes), so blur shows it empty again
    await userEvent.type(screen.getByLabelText('Amount'), '5');
    await userEvent.tab();
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('');
  });
});
