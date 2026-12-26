# Pass 13

Pass 13 starts from `pass-12` at b9f6fd6. Nothing in it is deployed yet.

## Pass 13 Group 0: T-1 and T-2

The Pass 12 third check ([docs/reviews/pass-12.md](pass-12.md#third-check-d807934), and the "Third check" section of `.superpowers/review-pass-12.md`) left two known gaps. Neither one got money wrong. Both are now fixed, and each fix started from a test that failed on the old code.

### T-1: an old client invoice in the opening no longer holds signing for good

**Before.** `WORKS_FINAL_ACCOUNT_OLD_INVOICE` refused to sign a works final account whenever the opening's party dues held an old invoice of the client. That held for a row on the job's site and for a row with no site, whatever the dates. A posted opening cannot be edited, so that client's works jobs could never be signed.

**Now:**
- **Only rows that could be for this job count.** The row must be on the job's own site (`project_id` equals the booking's project). The opening must also start on or after the booking date, because a job booked after the start day cannot have been billed before the ERP. A row with no site no longer counts.
- **A row in an opening that is not approved yet** is corrected in the opening, as before, and signing says so.
- **A row in an approved opening, which cannot change, is checked by the owner once per booking.**
  - The owner gives a reason (5 to 300 characters) at `POST /api/bookings/:id/works-final-account/old-invoices/check`.
  - The check is stored in `works_old_invoice_acks` with the owner's name and time, and an audit entry (`old_invoices_checked` on the booking) is written.
  - After the check, signing goes ahead.
  - The same request id again returns the first check. The same id with other details gets 409 `WORKS_OLD_INVOICE_REQUEST_CHANGED`. A second check of an invoice already checked gets 409 `WORKS_OLD_INVOICE_CHECKED`.
  - The check takes the booking row and then the final account FOR UPDATE, the same lock order as signing.
  - A reopen keeps the check, because the old invoice has not changed.
- **On screen.** The final account card has "Old invoices from before the ERP". Each invoice reads, for example: "Invoice B-7 of 1 Nov 2026: ₹2,360.00 still due when the ERP started. Not checked yet: the owner checks it before the account is signed." Once checked it reads: "Checked by … on …: "…". Signing does not wait for it." Only the owner sees **Check old invoices**.
- **Pre-check.** `precheck.sql` section 18 applies the narrowed rule: the job's site, and an opening on or after the booking date. Its rows are now for the owner to check, not a deploy blocker. Section 18b, which runs only once 0159 is there, lists the owner's checks. The file is still one read-only transaction ending in ROLLBACK. It gave exit 0, 0 `ERROR` lines and ended in ROLLBACK on a database at 0133 (126 migrations) and on one at 0159.

This replaces the Pass 12 deploy note that section 18 "must have 0 rows", and the third check's office rule for such clients.

### T-2: a credit agreed after signing is no longer stuck

**Before.** Take a credit agreed after the account was signed, while the final bill was posted. If its draft credit note was discarded, the note could not be made again, the credit could not be withdrawn, and the account could not be reopened. The account showed −₹1,000 to bill and never reached Settled.

**Now:**
- Signing records the agreed credits that the signature counted, in `works_final_accounts.signed_credit_ids`. Reopening clears the list.
- A credit agreed after signing is not on that list. When it is waiting, its note can be made again (`noteAgain` is true, and the route no longer waits for a last stage demand), or the credit can be withdrawn.
- After the note posts and the balance is paid, the account reaches **Settled**. After a withdrawal and payment, it reaches Settled too.
- A credit that the signature counted keeps both refusals: `WORKS_SIGNED_NO_CREDIT_NOTE` and `WORKS_SIGNED_CREDIT_FIXED`. That includes a credit agreed after a first signature, once a reopen and a new signature have counted it.
- An account signed before 0159 has no list. On such an account, every agreed credit counts, which is the earlier, stricter rule.
- The credits card shows "Agreed, needs its credit note" with a plain-English line for a credit agreed after signing, and "Taken off by the final account" for a credit the signature counted. **Withdraw** is offered only for a credit agreed after signing.

### Migration 0159

`0159_works_old_invoice_acks.sql` is journal idx 147, with `when` 1797311500000. It only adds, using `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` and `ADD COLUMN IF NOT EXISTS`. It adds:
- the table `works_old_invoice_acks`, unique on (booking, opening row), with the reason CHECKed at 5 to 300 characters;
- the nullable column `works_final_accounts.signed_credit_ids uuid[]`.

It takes no long lock.

### Rules kept

- Nothing new posts. The new route writes no journal, so nothing new goes through `accounting/posting.ts`.
- Credit notes are still drafted through `createSalesCreditNote` and approved by maker-checker.
- Gapless numbering and period locks are unchanged.
- Messages are in `ERROR_MESSAGES` and `CONFLICT_MESSAGES`, in plain English.

### Tests

New tests:
- `apps/api/src/works/pass13Fixes.test.ts` has 6 tests:
  - T-1 O1: a job booked after the opening date signs.
  - T-1: an invoice on the job's own site holds signing until the owner checks it. This test covers the owner-only check, the reason, another site's row, the audit entry, a replay, a changed replay, a second check, section 18 and 18b, and a reopen.
  - T-1: a check after signing is refused.
  - T-2 C1: the note is made again, posted and paid, and the account reaches Settled.
  - T-2: the credit is withdrawn and paid, and the account reaches Settled.
  - T-2: a counted credit keeps its refusals, also after a reopen and a new signature.
- `apps/api/src/db/worksOldInvoiceAcksMigration.test.ts`: 0159 runs twice, only adds, and is the last journal entry.
- `works/reReviewFixes.test.ts`: the deploy note 2 test now expects a row with no site not to hold signing. A new test covers a row in an opening that is not approved: correct it there, because the owner cannot check it.
- `WorksFinalAccount.test.tsx` gained 2 tests: the owner checks, and a manager sees the invoices while an opening that is not approved asks for a correction. `BookingCredits.test.tsx` gained 1 test (T-2). `messages.test.ts` now checks the new conflict message.

Nine API tests failed on the old code before the fix: the migration test, the 6 Pass 13 tests and the 2 deploy note 2 tests. They pass now.

### Verification

This was one full run after the last code change (c249bef):
- `pnpm typecheck`: green.
- `pnpm -r --workspace-concurrency=1 test`: **5,275 tests, all green.** Shared had 37 files and 505 tests, the API 421 files and 2,939 tests, and web 297 files and 1,831 tests.
- `pnpm build`: green. The web entry is 137.76 kB, and the precache has 385 entries (5,742.09 KiB).
- **e2e:** `e2e/pass-12.spec.ts` ran on the production build of c249bef with a fresh database (`e2e_p13a`):
  - the built API on 3981 and `vite preview` on 5981;
  - `company.gstin` 23AAAFA1234B1Z9, an address, and `approval.owner_self_approve` on;
  - `E2E_P4_RECORDS=disposable-company` and `E2E_P12_OPENING=post-opening`.

  Result: **30 passed out of 30.** No e2e file was changed.

### Commits

- c249bef: Pass 13 Group 0, T-1 and T-2 (code, migration 0159, tests and `precheck.sql`).
- This note follows in its own commit.
