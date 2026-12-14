/**
 * The design system (components in ./ui/) plus the older class-string exports, which now
 * point at the same styles so screens that still use them match the new look.
 */
import { buttonClass } from './ui/Button';
import { controlClass, controlHeight } from './ui/Input';

export * from './ui/index';

export const inputClass = `${controlClass} ${controlHeight} px-3`;
export const btnPrimary = buttonClass({ variant: 'primary' });
export const btnSecondary = buttonClass({ variant: 'secondary' });
export const btnSmall = buttonClass({ variant: 'secondary', size: 'sm' });
