import type { DocType } from '@aghora/shared';
import type { LucideIcon } from 'lucide-react';
import { ArchiveX, ArrowLeftRight, BadgeCheck, ClipboardCheck, ClipboardList, FileText, HardHat, KeyRound, ListChecks, PackageCheck, PackageX, ReceiptIndianRupee, ReceiptText, ShieldCheck, ShoppingCart, Siren, Wrench } from 'lucide-react';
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
  stock_audit: ClipboardCheck,
  stock_transfer: ArrowLeftRight,
  wastage: PackageX,
  asset_verification: Wrench,
  asset_writeoff: ArchiveX,
  qa_inspection: ShieldCheck,
  snag: ListChecks,
  rectification: ListChecks,
  handover: KeyRound,
  dlp_ticket: Siren,
  warranty: BadgeCheck,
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
  stock_audit: 'bg-cyan-50 text-cyan-700',
  stock_transfer: 'bg-sky-50 text-sky-600',
  wastage: 'bg-rose-50 text-rose-600',
  asset_verification: 'bg-slate-100 text-slate-600',
  asset_writeoff: 'bg-rose-50 text-rose-600',
  qa_inspection: 'bg-indigo-50 text-indigo-600',
  snag: 'bg-orange-50 text-orange-600',
  rectification: 'bg-orange-50 text-orange-600',
  handover: 'bg-emerald-50 text-emerald-600',
  dlp_ticket: 'bg-red-50 text-red-600',
  warranty: 'bg-slate-100 text-slate-600',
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
