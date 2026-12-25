-- Pass 12, 3.6: the material norms of a list line (tile, adhesive and grout for "Vitrified tile flooring").
-- A table of its own, so trade_rates is not changed.
CREATE TABLE IF NOT EXISTS "trade_rate_norms" (
  "trade_rate_id" uuid NOT NULL REFERENCES "trade_rates"("id"),
  "norm_id" uuid NOT NULL REFERENCES "material_norms"("id"),
  "created_by" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("trade_rate_id", "norm_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trade_rate_norms_norm_idx" ON "trade_rate_norms" ("norm_id");
