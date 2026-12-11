# Aghora Buildcon ERP: server runbook

This is how to run the ERP on one Linux server (VPS).
Every command runs on the server, from the repo folder `/opt/aghora`, unless it says otherwise.

## What runs

Three Docker containers, started by `deploy/docker-compose.yml`:

- **caddy**: the only thing open to the internet (ports 80 and 443). It serves the web app, gets the HTTPS certificate by itself, and passes `/api` calls to the api.
- **api**: the server program. On every start it updates the database tables (migrations), adds the chart of accounts and default settings if missing, then starts.
- **postgres**: the database. It is not reachable from outside the server.

Data lives in Docker volumes: `aghora_pgdata` (database), `aghora_files` (bill photos and PDFs), `aghora_caddy_data` (HTTPS certificates).
Inside the api container the files volume is always at `/data/files`. Do not change that path: the backup and restore scripts use it.
Backups go to `/backups` on the server, encrypted, and optionally to an off-site store.

To save typing, set this alias on the server (add it to `~/.bashrc`):

```sh
alias dc='docker compose -f /opt/aghora/deploy/docker-compose.yml'
```

The rest of this runbook uses `dc`.

## First deploy on a fresh server

You need: an Ubuntu 24.04 or Debian 12 server with at least 2 GB RAM and 20 GB disk, SSH access as a user with `sudo`, and a domain name.

1. **Set the server clock to India time.** Log times and dates then read in IST.

   ```sh
   sudo timedatectl set-timezone Asia/Kolkata
   ```

2. **Install Docker** (includes Docker Compose).

   ```sh
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER   # then log out and back in
   ```

3. **Turn on the firewall.** Allow only SSH, HTTP and HTTPS.

   ```sh
   sudo ufw allow 22/tcp
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw allow 443/udp
   sudo ufw enable
   ```

   Docker bypasses ufw for ports it publishes. That is fine here: only Caddy publishes ports (80, 443). Never add a `ports:` line to postgres or api.

4. **Point the domain at the server.** At your DNS provider, add an **A record**: name `erp` (or whatever you chose), value = the server's public IP. Wait until this shows the IP:

   ```sh
   getent hosts erp.example.com
   ```

5. **Get the code.**

   ```sh
   sudo mkdir -p /opt/aghora && sudo chown $USER /opt/aghora
   git clone https://github.com/gaganmanit/Aghora.git /opt/aghora
   cd /opt/aghora
   ```

6. **Fill in the settings.**

   ```sh
   cp deploy/.env.example deploy/.env
   chmod 600 deploy/.env
   openssl rand -hex 24      # paste as POSTGRES_PASSWORD
   openssl rand -base64 48   # paste as JWT_SECRET
   nano deploy/.env          # set DOMAIN, POSTGRES_PASSWORD, JWT_SECRET
   ```

   Leave `DATABASE_URL` empty. Leave `SEED_OWNER_*` empty (step 8 creates the owner).
   Keep a copy of `deploy/.env` in your password manager. You need it to rebuild the server.

7. **Start everything.** The first build takes a few minutes.

   ```sh
   dc up -d --build
   dc ps
   ```

   All three should say `Up (healthy)`. Caddy and the api can take up to a minute to get there.
   Open `https://erp.example.com`. You should see the sign-in page with a padlock.
   If HTTPS fails, check `dc logs caddy`. The usual cause is DNS not pointing here yet, or port 80/443 blocked.

8. **Create the owner.** It asks for the password twice (at least 8 characters).

   ```sh
   dc exec api npm run -s create-owner -- 9876543210 "Gaggan Sharma"
   ```

   Until an owner exists, `dc logs api` shows a big "NO USERS" warning. That is expected.

9. **Turn on the authenticator code (two-step sign-in) for the owner.** The app has no screen for this yet, so do it once from the server:

   ```sh
   sudo apt install -y jq qrencode
   DOMAIN=erp.example.com; PHONE=9876543210
   read -rsp 'Password: ' PW; echo
   TOKEN=$(curl -s https://$DOMAIN/api/auth/login -H 'content-type: application/json' \
     -d "{\"phone\":\"$PHONE\",\"password\":\"$PW\",\"device\":\"totp-setup\"}" | jq -r .accessToken)
   curl -s -X POST https://$DOMAIN/api/auth/totp/setup -H "authorization: Bearer $TOKEN" | jq -r .otpauthUrl | qrencode -t ansiutf8
   ```

   Scan the QR code with Google Authenticator (or any authenticator app). Then confirm with the 6-digit code it shows:

   ```sh
   curl -s https://$DOMAIN/api/auth/totp/enable -H "authorization: Bearer $TOKEN" \
     -H 'content-type: application/json' -d '{"code":"123456"}' | jq .totpEnabled
   ```

   It prints `true`. From now on sign-in asks for the code.

10. **Set up backups.** See [Backups](#backups) below. Do it on day one.

## Everyday commands

| Task | Command |
| --- | --- |
| Status | `dc ps` |
| Logs (follow) | `dc logs -f api` (or `caddy`, `postgres`) |
| Restart the api | `dc restart api` |
| Stop everything | `dc down` (data stays in the volumes) |
| Start everything | `dc up -d` |
| Database shell | `dc exec postgres psql -U aghora -d aghora` |

Never run `dc down -v`. The `-v` deletes the database and all files.

## Updating to a new version

```sh
cd /opt/aghora
deploy/backup.sh          # a fresh backup first
git pull
dc up -d --build
dc ps
```

Database migrations run by themselves when the api starts. Check `dc logs api` for "Database migrations applied" and "API listening".
Users may need to reload the app once to get the new version.

## Users

- Add users in the app: **Users → Add user**. Only an owner can do this.
- Roles: **owner** (everything, approves), **manager** (verifies, attendance, reports), **accountant** (enters bills, vouchers, wage sheets), **supervisor** (attendance on assigned sites only, never sees money).
- A supervisor sees only the projects you assign: **Users → Projects** on their row.
- To remove someone, press **Deactivate** on their row. Their sessions end at once. Users are never deleted, so the history stays complete.
- Another owner can also be added from the server: `dc exec api npm run -s create-owner -- <phone> "<name>"`.

## Lost phone or forgotten password

- **Lost phone (authenticator):** this turns off the code for that user and signs them out everywhere. They should set it up again (step 9 of the first deploy).

  ```sh
  dc exec api npm run -s reset-totp -- 9876543210
  ```

- **Forgotten password:** set a new one from the server. It asks for the new password twice and signs the user out everywhere. Tell them the new password in person or by phone.

  ```sh
  dc exec api npm run -s reset-password -- 9876543210
  ```

Both are recorded in the audit log as done by "system".

## Rotating secrets

- **JWT_SECRET** (do this if it may have leaked). Changing it alone does **not** sign anyone out: the app keeps people signed in with separate session tokens and gets new sign-in tokens with them. So change it, then end every session:

  ```sh
  openssl rand -base64 48        # new value
  nano deploy/.env               # replace JWT_SECRET
  dc up -d api
  dc exec api npm run -s revoke-all-sessions
  ```

  Everyone is now signed out and must sign in again. The audit log records it as done by "system".

- **POSTGRES_PASSWORD.** Change it in the database first, then in `deploy/.env`:

  ```sh
  NEW=$(openssl rand -hex 24); echo "$NEW"
  dc exec postgres psql -U aghora -d aghora -c "ALTER USER aghora PASSWORD '$NEW'"
  nano deploy/.env               # set POSTGRES_PASSWORD to the new value
  dc up -d
  ```

- **Backup key (age).** Make a new key pair (see [Backups](#backups)), put the new public key in `AGE_RECIPIENT`, and keep the **old private key** as long as you keep old backups. Old backups only open with the old key.

## If you think someone got in

For example: a lost laptop that was signed in, a leaked `deploy/.env`, or strange entries in the audit log.

1. Change `JWT_SECRET` and sign everyone out, exactly as in [Rotating secrets](#rotating-secrets). This ends every session at once.
2. Set new passwords for the affected users: `dc exec api npm run -s reset-password -- <phone>`.
   If a phone with the authenticator app is gone, also run `reset-totp` for that user.
3. If `deploy/.env` leaked, also change `POSTGRES_PASSWORD` (above).
4. Look at what was done: in the database shell, `select at, actor_id, role, action, entity, entity_id, ip from audit_log order by at desc limit 100;`.

Signing everyone out on its own (without a new `JWT_SECRET`) is `dc exec api npm run -s revoke-all-sessions`. App tabs that are already open then stop working within 15 minutes.

## Backups

`deploy/backup.sh` saves the database and the uploaded files, encrypted with [age](https://age-encryption.org), to `/backups/<date-time>/`. It keeps 14 days. If `BACKUP_REMOTE` is set, it also copies each backup off-site with rclone.

Set it up once:

1. **Make the key pair on your own computer, not on the server.** The private key must not live on the server. On a Mac: `brew install age`.

   ```sh
   age-keygen -o aghora-backup-key.txt
   ```

   It prints `Public key: age1...`. Store `aghora-backup-key.txt` in your password manager and on a USB stick. Without it, backups cannot be opened.

2. **On the server:**

   ```sh
   sudo apt install -y age rclone
   sudo mkdir -p /backups && sudo chown $USER /backups
   nano deploy/.env    # AGE_RECIPIENT=age1...  (the public key)
   deploy/backup.sh    # first run; should end with "done"
   ```

3. **Off-site copy (recommended).** Configure an rclone remote (for example Backblaze B2 or Google Drive) with `rclone config`, then set `BACKUP_REMOTE=<remote>:<bucket-or-folder>` in `deploy/.env`. rclone copies each night's folder; set a retention rule at the storage provider to delete old copies.

4. **Run it every night at 02:00 India time.** Open `crontab -e` and add these two lines:

   ```
   CRON_TZ=Asia/Kolkata
   0 2 * * * /opt/aghora/deploy/backup.sh >> /var/log/aghora-backup.log 2>&1
   ```

   `CRON_TZ` keeps the time at 02:00 IST even if the server clock is in another zone. Some cron versions ignore it; step 1 of the first deploy (server clock on India time) covers that case.

   Create the log file once: `sudo touch /var/log/aghora-backup.log && sudo chown $USER /var/log/aghora-backup.log`.

The user that runs cron must be in the `docker` group (step 2 of the first deploy).

## Restore drill (do this monthly)

A backup you have never restored is not a backup. The drill restores into a scratch database, prints counts, and deletes the scratch copy. The live system is not touched.

Copy the private key to the server just for the drill, then delete it:

```sh
nano /tmp/key.txt                          # paste the AGE-SECRET-KEY-... line
ls /backups                                # pick the latest folder
deploy/restore.sh /backups/20261211-020000 /tmp/key.txt --drill
shred -u /tmp/key.txt
```

It should end with "drill passed". Compare the counts with what you expect (users, posted entries, attachments).
The script first decrypts and reads both backup files to the end. If one is damaged or the key is wrong, it stops with an error before it changes anything.

## Full restore (disaster)

This **replaces** the live database and files with a backup. Everything entered after that backup is lost.

On a new server: do steps 1–7 of the first deploy (same `deploy/.env` values), then copy the backup folder into `/backups` (`rclone copy <remote>/<folder> /backups/<folder>`), then:

```sh
nano /tmp/key.txt
deploy/restore.sh /backups/20261211-020000 /tmp/key.txt     # type RESTORE when asked
shred -u /tmp/key.txt
```

The script first checks that both backup files decrypt and read; a damaged backup stops it before anything changes.
Then the api stops, the database and files are replaced, and the api starts again.
Sign in and check recent bills and the trial balance.

**If it stops part-way** with "the restore failed part-way", the api is stopped and the database or files may be half restored. The site is down, not wrong. Read the error above that line and fix the cause (often a full disk: `df -h /`). Then run the same restore command again; it starts from scratch each time. If that backup cannot be restored, use the one before it. Start the api again only after a restore has finished: `dc up -d api`.

## Logs

- `dc logs api`: one JSON line per request, plus errors. Startup lines are plain text.
- `dc logs caddy`: access log and HTTPS certificate messages.
- `dc logs postgres`: database messages.
- `/var/log/aghora-backup.log`: nightly backup results.

Docker keeps the last 50 MB of logs per container, so old lines roll off.

## What to watch

- **Is the site up?** Use a free uptime checker (for example UptimeRobot) on `https://erp.example.com/api/health`. It should answer `{"ok":true,"db":true}`.
- **Backups:** `tail /var/log/aghora-backup.log` should show "done" for last night. "FAILED" means no backup was made; read the line above it.
- **Disk space:** `df -h /` should stay under 80%. Backups, Docker images and the database all use this disk. `docker image prune` removes old images after updates.
- **Certificate:** Caddy renews by itself. If the site shows a certificate warning, read `dc logs caddy`.
- **Containers restarting:** `dc ps` showing "Restarting" means the api cannot start. `dc logs api` says why (often a wrong `deploy/.env` value).

## Testing the stack locally

On a laptop or test box with Docker:

```sh
cp deploy/.env.example deploy/.env
# set DOMAIN=localhost, POSTGRES_PASSWORD and JWT_SECRET as above,
# SEED_OWNER_PHONE=9800000001 and SEED_OWNER_PASSWORD=owner-pass-123
docker compose -f deploy/docker-compose.yml up -d --build
pnpm install
pnpm exec playwright install chromium
pnpm e2e
```

Caddy uses its own local certificate for `localhost`; the browser will warn, the test ignores it.
If Playwright cannot download its browser, point it at an installed Chrome: `E2E_CHROMIUM_PATH=/usr/bin/google-chrome pnpm e2e`.
The smoke test signs in as the seeded owner, creates a manager and an accountant, and takes a purchase bill from entry to a balanced trial balance. Use a throwaway stack for this: it adds test data every run.
