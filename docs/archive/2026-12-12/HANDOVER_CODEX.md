# Aghora Buildcon ERP: handover to Codex

Written 12 Dec 2026, 5:30 PM IST. Owner: Gaggan Sharma (GitHub `gaganmanit`).

Marking: **[live]** checked on the running system today. **[notes]** taken from project notes, not re-checked while writing this. **[unknown]** verify in the repo before relying on it.

## 1. Do this first (owner is blocked)

1. **Quotation bug.** On https://erp.urjaai.in, in a quotation, the Smart and Premium options cannot be selected. Only Essential works. Root cause not yet found. Reproduce on the live build, find the root cause, fix, add a test, deploy.
2. **Full ERP debugging.** Walk every module's real user flows on the running app (not only unit tests) and fix what breaks. The owner's rule: bugs must be caught before he meets them while serving a customer.
3. **Quotation PDF.** The quotation must come out as a properly designed PDF fit to send to a customer. A browser print of the screen is not acceptable. Style reference: `packages/Aghora_Buildcon_Packages_Dec2026.pdf` in the project folder.
4. **Passes 2 to 10** (section 5). Pass 2 research and gap plan exist; its builds are paused behind items 1 to 3.

## 2. Where things are

- Repo: https://github.com/gaganmanit/Aghora, branch `release-1`. Draft PR #1 to main is **not merged**; merge only when the owner says "merge".
- Live: https://erp.urjaai.in **[live]**. Pass 1 is deployed, commit `ab953e6` on `release-1`, 23 database migrations **[notes]**. Any work after that commit is not live; run `git log` and `git status` to see what is in progress **[unknown]**.
- Server path: `/opt/apps/aghora-erp` on `root@89.233.104.205`. Containers `aghora-postgres-1`, `aghora-api-1`, `aghora-caddy-1`. Caddy listens on `127.0.0.1:8088` behind the host nginx; vhost `/etc/nginx/conf.d/erp.urjaai.in.conf`.
- Stack **[notes]**: custom build, monorepo with API, web app (`apps/web`, UI components in `apps/web/src/components/ui/`) and a shared maths package; PostgreSQL with Drizzle migrations; Docker Compose; installable PWA for Android. Read the repo README for run and test commands **[unknown]**.
- Tests: 850 passing at pass 1 **[notes]**. Keep the full suite and typecheck green.
- Docs in the repo and project folder: spec `docs/specs/2026-12-11-aghora-erp-design.md`, ten-pass plan `docs/plans/2026-12-12-ten-passes.md`, release-1 status `docs/release-1-status.md`, reviews `docs/reviews/`, pass 1 review and screenshots `pass-01/`.
- `.superpowers/` in the repo is git-ignored scratch.

## 3. Deploy

`pass-01/deploy-pass-01.sh` is the working deploy script. It runs on the owner's Mac over SSH and does, in order: record state, `deploy/backup.sh`, fast-forward `release-1`, `docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.nginx.yml up -d --build`, then health checks (`/api/health`, container status, migration count).

Rules:
- Always back up before updating. Never run `down -v`.
- Deploy to production only with the owner's go-ahead.
- After deploy, check the site loads, the API is healthy, SSO sign-in works, and his other urjaai sites still answer.

## 4. Hard limits on the server

The VPS is shared with about 50 other sites and his mail server.

- Touch only `/opt/apps/aghora-erp`, the `aghora-*` containers and `/etc/nginx/conf.d/erp.urjaai.in.conf`.
- Never edit `/etc/nginx/sso/*` or `/opt/apps/sso`. Never restart nginx (reload only if the ERP vhost changes). Never stop other containers. Never touch the host PostgreSQL on 127.0.0.1:5432.
- Never print or copy passwords, tokens, keys or `deploy/.env`. Secrets live only in the server's `deploy/.env`.
- Backups are in `/backups` on the VPS, encrypted. The private key is only on the owner's Mac at `~/.config/aghora-erp/aghora-backup-key.txt`. Do not move it to the server.

## 5. The ten passes (owner's instruction, 12 Dec 2026)

- 10 passes. One pass = the **whole ERP**: all 13 modules built or deepened every pass. Never one module or one feature per pass; he rejected that as "a 10th of what I asked".
- Each pass also adds one new dashboard design, based on 10 real dashboard designs found online and actually opened (100 in total). No invented sources. Notes go in `docs/research/dashboards/pass-NN.md`.
- Every dashboard design stays saved and selectable in Settings, under Dashboard design. Two exist now: Classic and Procurement control.
- Each pass ends with: independent review, fixes, deploy, report with evidence (test counts, screenshots, sources).
- Pass 1 is done and live. Passes 2 to 10 are not started as builds.

## 6. Owner's decisions (do not reopen)

- Fully custom build. Do not propose ERPNext.
- The ERP is the full accounting system (double entry, GST, GSTR-2B, P&L). Not Tally.
- One legal entity: Aghora Buildcon, a new partnership firm, one GSTIN, one set of books. State code 23 (Madhya Pradesh), site Bhopal.
- Two business lines on the same base: turnkey construction on client land, and own land or JV development with unit sales.
- Quotation tiers are **Essential / Smart / Premium**.
- Hosting on his VPS at erp.urjaai.in. Android for site staff.
- Owner signs in only through his urjaai SSO (username `gagan`). No ERP password for him. Staff use phone and password. Only `/api/auth/sso` is SSO-protected in the vhost.
- Labour is both direct and through contractors, decided per trade.
- Target: usable in the week of 14 Dec 2026.

## 7. How he wants work done

- Answer first. Short. No filler. State errors as cause and fix.
- Never blur proposed, tested and delivered. Check on the live system before saying done.
- A plan or mockup is not a deliverable. A working end-to-end result is.
- Visual quality is a hard bar: polished commercial SaaS level (Stripe, Zoho Books). He rejected the first UI as "extremely bad". Look at real screenshots before showing him anything. Current design: Inter, lucide icons, blue primary, amber brand mark, slate sidebar.
- Use the debugging skill before fixing bugs: find the root cause first.
- Wording: never write "theka" or "thekedar". Use "civil labour contract" and "labour contractor".
- Company name is "Aghora Buildcon" everywhere. No logo is picked yet; app icons are placeholders.

## 8. Open items waiting on the owner

- His CA must confirm 13 accounting choices: end of `pass-01/review-and-accounting-decisions.md`.
- OK to schedule the nightly backup at 2 AM (root cron). Not scheduled yet **[notes]**.
- Off-site backup target (`BACKUP_REMOTE` is empty).
- Save the backup key file from his Mac into a password manager.
- Company GSTIN and address in Settings. GST invoices are refused until the GSTIN is set.

## 9. Known follow-ups from Release 1 (dated)

- GST summary basis (journal date vs status): before the first return, about 11 Jan 2027.
- Attendance loses unsaved edits on navigation: before supervisors start marking.
- Year-end closing of P&L accounts: before 31 Mar 2027.
- A 0% invoice with no GSTIN should print as "Bill of Supply".
- Smaller items: `docs/reviews/final-review.md`.
