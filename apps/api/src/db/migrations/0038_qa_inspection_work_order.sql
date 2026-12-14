ALTER TABLE "qa_inspections" ADD COLUMN "work_order_id" uuid;--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD COLUMN "project_wide" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD CONSTRAINT "qa_inspections_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "qa_inspections_work_order_idx" ON "qa_inspections" USING btree ("work_order_id");--> statement-breakpoint
ALTER TABLE "qa_inspections" ADD CONSTRAINT "qa_inspections_scope_check" CHECK (not ("qa_inspections"."project_wide" and "qa_inspections"."work_order_id" is not null));