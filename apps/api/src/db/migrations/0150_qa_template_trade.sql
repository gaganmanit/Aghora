-- Pass 12, 3.10: a checklist's trade, so a works job proposes the checklists of its own trades.
ALTER TABLE "qa_templates" ADD COLUMN IF NOT EXISTS "trade" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "qa_templates" ADD CONSTRAINT "qa_templates_trade_check" CHECK ("trade" is null or "trade" in ('earthwork','anti_termite','pcc','rcc','steel','shuttering','brickwork','plaster','waterproofing','flooring_tiling','stone_work','painting','putty_pop','false_ceiling','doors_windows','plumbing','sanitary','electrical','fabrication','kitchen','demolition','other'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- Tag the starter checklists already installed, by their code, only where no trade is set yet. FINISH (the whole-house check) stays without one.
UPDATE "qa_templates" SET "trade" = v.trade FROM (VALUES
  ('EXC','earthwork'),('PCC','pcc'),('RCC-FTG','rcc'),('RCC-COL','rcc'),('RCC-SLAB','rcc'),('BRICK','brickwork'),
  ('PLASTER','plaster'),('PLUMB-PT','plumbing'),('ELEC','electrical'),('WPF','waterproofing'),('FLOOR','flooring_tiling')
) AS v(code, trade) WHERE "qa_templates"."code" = v.code AND "qa_templates"."trade" IS NULL;
