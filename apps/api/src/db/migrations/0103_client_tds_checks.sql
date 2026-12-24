-- Pass 10, 2.4: TDS deducted from us by clients, checked against Form 168 (earlier 26AS). One
-- check per 1180 TDS Receivable line: the date it was seen in Form 168, the amount seen there (not
-- more than the line), a note, and who checked it. Matching is typed; Form 168 is not imported.
-- The line id carries no foreign key: journal lines are append-only (UPDATE, DELETE and TRUNCATE
-- are refused by trigger), so a line never goes away, and a foreign key would make TRUNCATE on
-- journal_lines fail on the key before the append-only trigger can refuse it. The API checks that
-- the line is a debit to 1180. Re-runnable.
CREATE TABLE IF NOT EXISTS "client_tds_checks" (
  "journal_line_id" uuid PRIMARY KEY,
  "seen_on" date NOT NULL,
  "seen_paise" bigint NOT NULL,
  "note" text,
  "checked_by" uuid NOT NULL REFERENCES "users"("id"),
  "checked_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "client_tds_checks_paise_check" CHECK ("seen_paise" > 0)
);
