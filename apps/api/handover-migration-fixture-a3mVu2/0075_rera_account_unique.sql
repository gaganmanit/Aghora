-- Pass 8 review M-3: one bank account is the RERA account of one project only, so a project's
-- "paid in" never counts another project's deposits. 0065 (not on live before this release) adds
-- the column, so no project can share one yet; the pre-check lists any that do. Safe to re-run.
CREATE UNIQUE INDEX IF NOT EXISTS "projects_rera_account_unique" ON "projects" ("rera_account_id") WHERE "rera_account_id" is not null;
