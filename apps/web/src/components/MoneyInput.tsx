import { formatINR, rupeesToPaise } from '@aghora/shared';
import { useEffect, useRef, useState } from 'react';
import { cn } from './ui/cn';
import { controlClass, controlHeight } from './ui/Input';

/** Paise as plain rupees for editing: 12345678 -> "123456.78". Integer maths only. */
export function paiseToRupeeText(paise: number | null | undefined): string {
  if (paise == null || Number.isNaN(paise)) return '';
  return formatINR(paise).replace('₹', '').replace(/,/g, '');
}

/**
 * Rupee text box that emits integer paise (null when empty). Accepts Indian grouping ("1,23,456.78").
 * Text that is not a valid amount emits NaN, which the form schema rejects, so submit is blocked until it is fixed.
 * On blur a valid amount is tidied ("5" -> "5.00"); invalid text stays visible. A value changed from outside (form reset) re-syncs the text.
 */
export function MoneyInput({
  value,
  onChange,
  id,
  invalid,
  className,
  align = 'left',
  ...rest
}: {
  value: number | null | undefined;
  onChange: (paise: number | null) => void;
  id?: string;
  invalid?: boolean;
  /** `right` for amount columns in a lines table. */
  align?: 'left' | 'right';
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>) {
  const [text, setText] = useState(paiseToRupeeText(value));
  const lastEmitted = useRef<number | null | undefined>(value);
  useEffect(() => {
    if (!Object.is(value, lastEmitted.current)) {
      lastEmitted.current = value;
      setText(paiseToRupeeText(value));
    }
  }, [value]);
  const emit = (v: number | null) => {
    lastEmitted.current = v;
    onChange(v);
  };
  return (
    <div className="relative">
      <span aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-slate-400">
        ₹
      </span>
      <input
        {...rest}
        id={id}
        inputMode="decimal"
        className={cn(controlClass, controlHeight, 'pr-3 pl-7 tabular-nums', align === 'right' && 'text-right', className)}
        aria-invalid={invalid || undefined}
        value={text}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          if (t.trim() === '') return emit(null);
          try {
            emit(rupeesToPaise(t));
          } catch {
            emit(Number.NaN);
          }
        }}
        onBlur={() => {
          // Normalise a valid amount; leave invalid text visible so the error is not hidden.
          if (value == null || !Number.isNaN(value)) setText(paiseToRupeeText(value));
        }}
      />
    </div>
  );
}
