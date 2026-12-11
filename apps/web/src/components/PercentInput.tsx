import { useEffect, useRef, useState } from 'react';
import { inputClass } from './ui';

const bpsToText = (bps: number | null | undefined) => (bps == null || Number.isNaN(bps) ? '' : String(bps / 100));

/** "12.5" -> 1250. At most two decimals; integer maths only. Throws on anything else. */
export function percentToBps(text: string): number {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) throw new Error('Invalid percentage');
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/**
 * Percent text box (e.g. "12.5") that emits whole basis points (null when empty).
 * Invalid text emits NaN, which the form schema rejects, so submit is blocked until it is fixed.
 */
export function PercentInput({
  value,
  onChange,
  invalid,
  id,
  ...rest
}: {
  value: number | null | undefined;
  onChange: (bps: number | null) => void;
  invalid?: boolean;
  id?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>) {
  const [text, setText] = useState(bpsToText(value));
  const lastEmitted = useRef<number | null | undefined>(value);
  useEffect(() => {
    if (!Object.is(value, lastEmitted.current)) {
      lastEmitted.current = value;
      setText(bpsToText(value));
    }
  }, [value]);
  const emit = (v: number | null) => {
    lastEmitted.current = v;
    onChange(v);
  };
  return (
    <div className="flex items-center gap-2">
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
          if (t.trim() === '') return emit(null);
          try {
            emit(percentToBps(t));
          } catch {
            emit(Number.NaN);
          }
        }}
        onBlur={() => {
          if (value == null || !Number.isNaN(value)) setText(bpsToText(value));
        }}
      />
      <span aria-hidden className="text-slate-700">%</span>
    </div>
  );
}
