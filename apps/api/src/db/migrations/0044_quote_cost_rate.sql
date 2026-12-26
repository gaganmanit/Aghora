-- Pass 7, 2.2: our cost per sq ft for each package, entered by the owner on the rate card and
-- copied onto each quotation's tiers when it is made. Shown to owners and managers as the
-- margin on approval; never printed. Null means the cost is not known.
ALTER TABLE "quote_tiers" ADD COLUMN "cost_rate_paise" bigint;--> statement-breakpoint
ALTER TABLE "quote_tiers" ADD CONSTRAINT "quote_tiers_cost_rate_check" CHECK ("cost_rate_paise" is null or "cost_rate_paise" >= 0);--> statement-breakpoint
ALTER TABLE "quotation_tiers" ADD COLUMN "cost_rate_paise" bigint;--> statement-breakpoint
ALTER TABLE "quotation_tiers" ADD CONSTRAINT "quotation_tiers_cost_rate_check" CHECK ("cost_rate_paise" is null or "cost_rate_paise" >= 0);
