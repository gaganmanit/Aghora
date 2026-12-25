-- Pass 11, 4.9 (research D4): the audit page filters by person and date. Re-runnable.
CREATE INDEX IF NOT EXISTS "audit_log_actor_at_idx" ON "audit_log" ("actor_id", "at");
