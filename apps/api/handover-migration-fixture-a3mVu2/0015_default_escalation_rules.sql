-- Hand-written: the default escalation matrix (stream D). Owners can edit or switch these off on the Escalations screen.
INSERT INTO "escalation_rules" ("name", "source", "condition", "level1_hours", "level2_hours", "level3_hours", "level1_role", "level2_role", "level3_role") VALUES
  ('Documents waiting for approval', 'approval_pending', NULL, 24, 48, 72, 'accountant', 'manager', 'owner'),
  ('Expired documents not renewed', 'document_expiry', NULL, 0, 72, 168, 'accountant', 'manager', 'owner'),
  ('GSTR-2B mismatches not resolved', 'gst_mismatch', NULL, 72, 168, 336, 'accountant', 'manager', 'owner'),
  ('Bank lines not reconciled', 'bank_unreconciled', NULL, 168, 336, 720, 'accountant', 'accountant', 'owner');
