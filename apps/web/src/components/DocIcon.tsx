import type { DocType } from '@aghora/shared';
import type { LucideIcon } from 'lucide-react';
import { BadgeCheck, Calculator, CalendarCheck, ClipboardList, FileSignature, FileText, HardHat, NotebookPen, PackageCheck, ReceiptIndianRupee, ReceiptText, Ruler, ShoppingCart } from 'lucide-react';
import { cn } from './ui/cn';

export const DOC_ICON: Record<DocType, LucideIcon> = {
  voucher: ReceiptText,
  purchase_bill: ReceiptIndianRupee,
  sales_invoice: FileText,
  wage_sheet: HardHat,
  indent: ClipboardList,
  purchase_order: ShoppingCart,
  grn: PackageCheck,
  vendor_verification: BadgeCheck,
  work_order: FileSignature,
  measurement: Ruler,
  ra_bill: Calculator,
  dpr: NotebookPen,
  attendance_day: CalendarCheck,
};

/** Soft tint per document type, so lists of mixed documents scan quickly. */
export const DOC_TONE: Record<DocType, string> = {
  voucher: 'bg-blue-50 text-blue-600',
  purchase_bill: 'bg-amber-50 text-amber-600',
  sales_invoice: 'bg-emerald-50 text-emerald-600',
  wage_sheet: 'bg-violet-50 text-violet-600',
  indent: 'bg-sky-50 text-sky-600',
  purchase_order: 'bg-indigo-50 text-indigo-600',
  grn: 'bg-teal-50 text-teal-600',
  vendor_verification: 'bg-emerald-50 text-emerald-600',
  work_order: 'bg-orange-50 text-orange-600',
  measurement: 'bg-cyan-50 text-cyan-700',
  ra_bill: 'bg-rose-50 text-rose-600',
  dpr: 'bg-lime-50 text-lime-700',
  attendance_day: 'bg-violet-50 text-violet-600',
};

/** The document type's icon in a tinted square. */
export function DocIcon({ type, className }: { type: DocType; className?: string }) {
  const Icon = DOC_ICON[type];
  return (
    <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', DOC_TONE[type], className)}>
      <Icon className="size-[18px]" aria-hidden="true" strokeWidth={1.9} />
    </span>
  );
}
