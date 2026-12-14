import { dateSchema } from '@aghora/shared';
import { formatDate } from '../../components/ui';
import { todayIst } from '../../workflow';

export function assetDateError(date: string, min?: string): string | undefined {
  const today = todayIst();
  if (min && min > today) return 'The register has a future date. Check the asset history before continuing.';
  if (!dateSchema.safeParse(date).success) return 'Enter a valid date.';
  if (date > today) return 'Choose today or an earlier date.';
  if (min && date < min) return `Choose ${formatDate(min)} or later.`;
}
