import { cn } from './ui';

/**
 * Pass 13, 1.7 (research D1): the language of one WhatsApp message. The server writes each text
 * in the party's own language (set on the party); this switch changes the next message only, and
 * nothing is saved.
 */
export type ShareLang = 'en' | 'hi';

/** "?lang=hi" (or "&lang=hi" after another parameter); nothing for the party's own language. */
export function langParam(lang: ShareLang | undefined, after = false): string {
  return lang ? `${after ? '&' : '?'}lang=${lang}` : '';
}

const LABEL: Record<ShareLang, string> = { en: 'English', hi: 'हिंदी' };

/**
 * A two-way हिंदी / English switch. `shown` is the language of the text on screen (the server's
 * `lang`); with `own`, a third choice "Their language" leaves it to the party (for buttons that
 * read the text only when pressed).
 */
export function ShareLangSwitch({
  value,
  onChange,
  shown,
  own = false,
  className,
}: {
  value: ShareLang | undefined;
  onChange: (lang: ShareLang | undefined) => void;
  shown?: ShareLang;
  own?: boolean;
  className?: string;
}) {
  const current = value ?? (own ? undefined : (shown ?? 'en'));
  const options: Array<{ id: ShareLang | undefined; label: string }> = [
    ...(own ? [{ id: undefined, label: 'Their language' }] : []),
    { id: 'en' as const, label: LABEL.en },
    { id: 'hi' as const, label: LABEL.hi },
  ];
  return (
    <div role="radiogroup" aria-label="Language of this message" className={cn('inline-flex max-w-full gap-1 rounded-lg bg-slate-100 p-1 print:hidden', className)}>
      {options.map((o) => {
        const active = o.id === current;
        return (
          <button
            key={o.id ?? 'own'}
            type="button"
            role="radio"
            aria-checked={active}
            lang={o.id === 'hi' ? 'hi' : undefined}
            onClick={() => onChange(o.id)}
            className={cn(
              'inline-flex min-h-10 shrink-0 items-center rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors md:min-h-8',
              active ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200' : 'text-slate-600 hover:text-slate-900',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
