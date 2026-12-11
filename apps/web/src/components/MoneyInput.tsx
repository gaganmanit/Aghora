import { formatINR, rupeesToPaise } from '@aghora/shared';
import { useState } from 'react';
import { inputClass } from './ui';

/** Paise as plain rupees for editing: 12345678 -> "123456.78". Integer maths only. */
export function paiseToRupeeText(paise: number | null | undefined): string {
  if (paise == null) return '';
  return formatINR(paise).replace('₹', '').replace(/,/g, '');
}

/**
 * Rupee text box that emits integer paise (null when empty). Accepts Indian grouping ("1,23,456.78").
 * Text that is not a valid amount is not emitted; on blur the box shows the last good value.
 */
export function MoneyInput({
  value,
  onChange,
  id,
  invalid,
  ...rest
}: {
  value: number | null | undefined;
  onChange: (paise: number | null) => void;
  id?: string;
  invalid?: boolean;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>) {
  const [text, setText] = useState(paiseToRupeeText(value));
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden className="text-slate-700">₹</span>
      <input
        {...rest}
        id={id}
        inputMode="decimal"
        className={inputClass}
        aria-invalid={invalid || undefined}
        value={text}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          if (t.trim() === '') return onChange(null);
          try {
            onChange(rupeesToPaise(t));
          } catch {
            // half-typed or invalid: wait for more input
          }
        }}
        onBlur={() => setText(paiseToRupeeText(value))}
      />
    </div>
  );
}
