# Aghora Buildcon ERP: server runbook

This is how to run the ERP on one Linux server (VPS).
Every command runs on the server, from the repo folder `/opt/aghora`, unless it says otherwise.

## What runs

Three Docker containers, started by `deploy/docker-compose.yml`:

- **caddy**: the only thing open to the internet (ports 80 and 443; on a server that already runs nginx see [Behind an existing nginx](#behind-an-existing-nginx-shared-server)). It serves the web app, gets the HTTPS certificate by itself, and passes `/api` calls to the api.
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

9. **Turn on the authenticator code (two-step sign-in) for the owner.** Sign in to the app, open **My account**, and choose **Turn on two-step sign-in**. Scan the QR code with Google Authenticator (or any authenticator app), type the 6-digit code it shows together with your password, and confirm. From now on sign-in asks for the code.

10. **Set up backups.** See [Backups](#backups) below. Do it on day one.

## Behind an existing nginx (shared server)

Use this when the server already runs nginx on ports 80 and 443 for other sites. Caddy then serves plain HTTP only, on `127.0.0.1:8088`; nginx handles HTTPS and proxies to it. Everything else in this runbook applies unchanged. Domain: `erp.urjaai.in`.

1. **DNS.** `dig +short erp.urjaai.in` must print this server's public IP. Fix the A record first if not.

2. **Port 8088 must be free.** `ss -ltnp | grep 8088` prints nothing when it is. If something uses it, pick another port: set `HTTP_BIND=127.0.0.1:8090` in `deploy/.env` and use the same port in `proxy_pass` in the vhost (step 3). Keep `127.0.0.1` so Caddy is never reachable from outside.

3. **Install the vhost.**

   ```sh
   sudo cp deploy/nginx/erp.urjaai.in.conf /etc/nginx/conf.d/
   sudo mkdir -p /var/www/certbot
   ```

   The vhost includes the urjaai SSO's snippets from `/etc/nginx/sso/` (see [Owner sign-in through the urjaai SSO](#owner-sign-in-through-the-urjaai-sso) below). Until you set that up, leave `CHANGE_ME_SSO_PROXY_SECRET` as it is: the API has SSO turned off and answers 404 there. On a server without the SSO, install it without that part instead:
   `sed '/^ *# SSO begin$/,/^ *# SSO end$/d' deploy/nginx/erp.urjaai.in.conf | sudo tee /etc/nginx/conf.d/erp.urjaai.in.conf`

4. **Certificate.** First check how the other vhosts get theirs: `grep -rn ssl_certificate /etc/nginx/conf.d/`. If they use a wildcard certificate for `*.urjaai.in`, put those two paths into `ssl_certificate` and `ssl_certificate_key` in the new vhost and skip to step 5. Otherwise issue one with certbot. The vhost has no certificate yet, so for the first run comment out the whole `listen 443` server block (or use the nginx plugin, which edits for you), then:

   ```sh
   sudo certbot certonly --webroot -w /var/www/certbot -d erp.urjaai.in
   # or: sudo certbot --nginx -d erp.urjaai.in
   ```

   Put the 443 block back. Certbot's timer renews it; the renewal reloads nginx with `--deploy-hook "systemctl reload nginx"` if your other sites do not already do so.

5. **Check and reload nginx.** `sudo nginx -t && sudo systemctl reload nginx`

6. **Start the stack with both compose files.**

   ```sh
   cd /opt/aghora
   docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.nginx.yml up -d --build
   ```

   Use the same two files for every later command: set the alias to
   `alias dc='docker compose -f /opt/aghora/deploy/docker-compose.yml -f /opt/aghora/deploy/docker-compose.nginx.yml'`.
   Without the override, `dc up -d` would try to take ports 80 and 443 and fail.

7. **Check.** `curl -s https://erp.urjaai.in/api/health` should answer `{"ok":true,"db":true}`. `dc ps` shows `127.0.0.1:8088->80/tcp` for caddy and nothing on 80/443.

Real client IPs: nginx sends the client address in `X-Forwarded-For` (overwriting anything the client sent), Caddy trusts it because nginx arrives from the docker bridge (`TRUSTED_PROXIES` in `deploy/docker-compose.nginx.yml`), and the api's sign-in rate limiter then counts each user separately. If every user seems to share one IP in `audit_log`, the vhost's `proxy_set_header X-Forwarded-For` line or `TRUSTED_PROXIES` is wrong.

Backups: `deploy/backup.sh` and `deploy/restore.sh` only use the postgres and api containers, which the override does not change, so they work as written in both modes and need no extra option.

### Owner sign-in through the urjaai SSO

The owner signs in with his urjaai SSO account (the one every `*.urjaai.in` app uses) instead of an ERP phone and password. Staff (manager, accountant, supervisor) keep phone + password (+ authenticator). The sign-in page then shows **Owner: sign in with urjaai SSO**.

How it works: the vhost protects only `location = /api/auth/sso` with the SSO (`protect-owner.inc`). There nginx asks the SSO who is signed in and passes `X-SSO-User` and `X-SSO-Role`, plus `X-SSO-Secret`, a secret only nginx and the api know. The api signs in the owner only if the secret matches `SSO_PROXY_SECRET`, the role is `owner` and the user is `SSO_OWNER_USERNAME`. **Every other location blanks those three headers (`proxy_set_header X-SSO-User "";` and so on); that blanking, together with the secret, is what stops anyone from forging them.** The SSO cookie goes to every `*.urjaai.in` site, so never remove those lines or add another location without them.

1. **Generate the secret and set the owner's SSO username** in `deploy/.env`:

   ```sh
   openssl rand -hex 32        # paste as SSO_PROXY_SECRET
   ```

   ```
   SSO_OWNER_USERNAME=gagan
   SSO_PROXY_SECRET=<the 64 hex characters>
   ```

2. **Put the same secret in the vhost**, replacing `CHANGE_ME_SSO_PROXY_SECRET` in `/etc/nginx/conf.d/erp.urjaai.in.conf`.

   *If the vhost is already installed* (from before the SSO), do not `cp` the template over it: that would lose your certificate lines. Diff first, then add the `# SSO begin` ... `# SSO end` block, the `proxy_set_header X-SSO-User/Role/Secret "";` and `proxy_set_header Cookie "";` lines in `location /`, keeping your own `ssl_certificate` lines and pasting the secret:

   ```sh
   diff -u /etc/nginx/conf.d/erp.urjaai.in.conf deploy/nginx/erp.urjaai.in.conf
   ```

   Keep any backup of the old file outside `conf.d/` (or with a name not ending in `.conf`), so nginx does not load it too.

   **Before reloading, check the server's real SSO snippets** (`sudo cat /etc/nginx/sso/{endpoints,endpoints-owner,protect-owner}.inc`; the template was only tested against stand-ins):
   - `protect-owner.inc` has no `proxy_pass` and no `proxy_set_header Host` of its own (a second `Host` header would be sent).
   - No server-level `proxy_intercept_errors on;` in the included files. Together with an `error_page 401/403` it would swallow the API's own JSON 401/403 answers (wrong password, expired token) and send staff to the SSO login page.
   - No regex or `^~` locations that overlap `/api/`, `/assets/` or `/sso`.

   Then check and reload nginx:

   ```sh
   sudo nginx -t && sudo systemctl reload nginx
   ```

   The vhost file now holds a secret: keep it readable by root only (`sudo chmod 600 /etc/nginx/conf.d/erp.urjaai.in.conf`) and do not copy it back into git.

3. **Restart the api** so it reads the new settings: `dc up -d api` (a plain `dc restart` does not reread `deploy/.env`).

4. **Link the owner** (creates an owner with no phone and no usable password; running it again changes nothing):

   ```sh
   dc exec api npm run -s link-sso-owner -- --sso gagan --name "Gaggan <surname>"
   ```

5. **Check.** `curl -s https://erp.urjaai.in/api/auth/sso/enabled` answers `{"enabled":true}`. Open https://erp.urjaai.in/login and press **Owner: sign in with urjaai SSO**: you land on the dashboard as the owner. If you come back to the sign-in page with "SSO sign-in failed", `dc logs api | grep "SSO sign-in refused"` says why (wrong secret, not an owner, a different SSO user, or the owner is not linked or is inactive).

   Also run these after the reload (they prove the SSO did not take over the other paths):

   ```sh
   # wrong password: 401 with JSON, not a 302 to the SSO login
   curl -si -X POST https://erp.urjaai.in/api/auth/login -H 'content-type: application/json' \
     -d '{"phone":"0000000000","password":"x","device":"t"}'
   curl -si https://erp.urjaai.in/api/me                    # 401 JSON
   # forged identity headers sign nobody in (401 JSON, not a session)
   curl -si https://erp.urjaai.in/api/me -H 'X-SSO-User: gagan' -H 'X-SSO-Role: owner'
   # without the SSO cookie: 302 to auth.urjaai.in
   curl -si https://erp.urjaai.in/api/auth/sso
   ```

   Last, confirm the access log keeps the secret out: after a test sign-in, `dc logs caddy | grep -ci sso-secret` must print `0` (and `dc logs caddy | grep -c 'sso#code'` too).

Turning it off: empty `SSO_OWNER_USERNAME` or `SSO_PROXY_SECRET` and `dc up -d api`. To change the secret, change it in both `deploy/.env` and the vhost, reload nginx, then `dc up -d api`. The owner's ERP sessions are ordinary sessions: **Users -> Revoke sessions** and `revoke-all-sessions` end them as usual, and an SSO owner cannot use a password, only the SSO or an [email code](#sign-in-by-email) (password sign-in, My account's password and authenticator sections are not available to them).

**The ERP session is independent of the SSO session.** It lasts up to 30 days and renews itself while used. Signing out of the SSO, changing the password there, or losing the owner role in the SSO does **not** end it. After an SSO compromise, or on a lost device, end it yourself: **My account** (sign out other devices), **Users -> Revoke sessions**, or `dc exec api npm run -s revoke-all-sessions`.

**An existing phone-based owner.** `link-sso-owner` always creates a *new* owner, so an owner who already signs in with phone and password would have history under two users. Once SSO works, deactivate the old one (Users) or keep it deliberately as a break-glass login (below).

**Break-glass when the SSO is down or misconfigured.** A user with an SSO username cannot use password sign-in at all, so `reset-password` on the SSO owner does nothing (it needs a phone), and giving that user a phone does not help (the login refuses any user with an SSO username). What works: an [email code](#sign-in-by-email), if the owner added an email before. Otherwise add a phone-based owner from the server and use it until the SSO is back, then deactivate it:

```sh
dc exec api npm run -s create-owner -- 9876543210 "Gaggan Sharma (break-glass)"
```

Better still, create one such owner right after the first SSO sign-in works, and keep its password sealed. If an owner already signs in by phone, `reset-password` works for that one as usual.

## A second address for the ERP (outside the SSO's domain)

The ERP also answers on `erp.aghorabuildcon.com`, from the same containers and database. Staff sign in there as usual. The urjaai SSO cookie exists only on `*.urjaai.in`, so the owner's sign-in link on the new address opens `https://erp.urjaai.in/api/auth/sso?app=1` and comes back to `https://erp.aghorabuildcon.com/sso` with the single-use code. **Keep `erp.urjaai.in` running**: without it the owner cannot sign in.

1. **DNS.** An A record for `erp.aghorabuildcon.com` to this server's public IP.
2. **Certificate.** Install only the `listen 80` server block of `deploy/nginx/erp.aghorabuildcon.com.conf` first, reload nginx, then `sudo certbot certonly --webroot -w /var/www/letsencrypt -d erp.aghorabuildcon.com --deploy-hook "systemctl reload nginx"`.
3. **Vhost.** `sudo cp deploy/nginx/erp.aghorabuildcon.com.conf /etc/nginx/conf.d/ && sudo nginx -t && sudo systemctl reload nginx`
4. **Settings.** In `deploy/.env`: `APP_URL=https://erp.aghorabuildcon.com` and `SSO_URL=https://erp.urjaai.in`, then `dc up -d api`.
5. **Check.** `curl -s https://erp.aghorabuildcon.com/api/auth/sso/enabled` answers with `"url":"https://erp.urjaai.in/api/auth/sso?app=1"`; the same request on `erp.urjaai.in` answers `{"enabled":true}` only. Then sign in as the owner on the new address.

An installed phone app belongs to the address it was installed from: install it again from the new one. Browsers keep sign-ins and unsent drafts per address too, so send drafts before changing over.

## Sign-in by email

Anyone with an email on their account, the SSO owner included, can choose **Email me a code** on the sign-in page and type the 6-digit code they receive. Phone and password, and the SSO, keep working. A user with two-step sign-in is still asked for the authenticator code.

1. **Mailbox.** Use one made for this only (`erp@aghorabuildcon.com` in mailcow), not a person's.
2. **Settings.** In `deploy/.env`: `SMTP_HOST=mail.urjaai.in`, `SMTP_USER=erp@aghorabuildcon.com` and `SMTP_PASSWORD='...'`, then `dc up -d api`. If any is empty, email sign-in is off.
3. **Check.** `curl -s https://erp.aghorabuildcon.com/api/auth/email/enabled` answers `{"enabled":true}`.
4. **Each person** adds their email under **My account -> Sign in with email**; a code sent there proves it is theirs. An email the owner typed in when adding a user works at once, so check its spelling: whoever reads that inbox can sign in.

No code arrives: `dc logs api | grep "not sent"` shows a refusal by the mail server. Nothing there means that the email is not on an active account, or the code is in the spam folder. One address gets at most 5 codes in 15 minutes and 20 in a day. Restarting the api cancels codes not yet used.

If someone loses control of their inbox, deactivate the user or change their email, then **Users -> Revoke sessions**.

## Website enquiries

The form on aghorabuildcon.com sends each enquiry from its own server to `POST /api/website-enquiries`. It becomes a new lead with the source "Website enquiry", assigned to the first active owner. Sending the same enquiry twice does not add a second lead.

- **Key.** `openssl rand -hex 32` into `WEBSITE_ENQUIRY_KEY` in `deploy/.env`, then `dc up -d api`. The same value goes into `aghora-private/erp_key` (mode 600) on the website's server. Empty means off (404).
- **If the ERP cannot be reached,** the website keeps the enquiry in `aghora-private/erp-queue/`, says so in the alert email, writes the reason to `aghora-private/alert-errors.log`, and tries again when the next enquiry comes in.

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

## Keeping open tabs usable during web updates

The web container keeps its content-hashed JS, CSS and fonts in the dedicated `web_assets` volume. The unprivileged startup helper installs the new build and retains files from the previous build for seven days after their retirement. Restarting the current build keeps that retirement date. The web image contains `index.html`, the service worker and other application pages. Those files always come from the current image.

Retaining the old files lets a tab opened before a deployment download its original PDF renderer and dependencies. A missing content hash still returns HTTP 404. Never replace an old hashed filename with the new file's contents. Never remove `web_assets` during a routine deployment.

For the first deployment of asset retention, seed the volume with the exact public assets from the running image and any required rollback images before replacing the web container. Pin their image IDs first. The example below uses the Compose project name `aghora`, so its volume is `aghora_web_assets`. Confirm the actual project name and volume name on the target deployment before running it. Use only trusted Aghora web images.

```sh
previous_web_image=$(docker inspect --format '{{.Image}}' aghora-caddy-1)
# Run the normal build and verification steps before this first-time seed.
# Use the oldest required rollback image first, then the running image last.
set -o pipefail
docker run --rm --network none --entrypoint sh "$previous_web_image" -ec \
  'cd /srv/assets && tar -cf - .' | \
  docker run --rm -i --network none \
    --mount type=volume,source=aghora_web_assets,target=/var/lib/aghora-web \
    --entrypoint sh aghora-web:latest -ec '
      seed_dir=$(mktemp -d)
      trap "rm -rf \"$seed_dir\"" EXIT
      tar -xf - -C "$seed_dir"
      asset-retain "$seed_dir" /var/lib/aghora-web
    '
# Then start the verified web container through the normal Compose command.
```

The source archive must contain only the public `/srv/assets` directory. The helper accepts regular files with hashed public asset names and excludes symlinks, pages, service workers and environment files. The seed container mounts only the dedicated web asset volume. It needs no network, database, uploads, certificate or configuration volumes. Docker initializes the new volume with the image's unprivileged ownership.

**Retention never blocks startup.** The container starts through `web-start`, which runs `asset-retain` first. If the helper fails (full disk, a permission change, a symlink in the volume), the log shows a block starting `ASSET RETENTION FAILED` and Caddy starts anyway. If the volume still holds every file of the new build it is served as usual. Otherwise the current build's files are served from the image, so new tabs work and tabs opened before the release may need a reload. A build that changes the content of an already retained file name keeps the retained file and logs `asset-retain: WARNING`. After a deploy, check `docker compose logs caddy | grep -E 'ASSET RETENTION FAILED|asset-retain: WARNING'` and fix the volume before the next release.

After deployment, verify the previously failed asset URL returns JavaScript with the exact old contents, the new index references the new bundle, and a fabricated missing hash still returns 404. Also verify the PDF download from an already open tab and from a fresh tab. Check the volume size during regular maintenance. Each later web startup prunes retired hashed regular files after seven complete days. No scheduled task is needed.

## Users

- Add users in the app: **Users → Add user**. Only an owner can do this.
- Roles: **owner** (everything, approves), **manager** (verifies, attendance, reports), **accountant** (enters bills, vouchers, wage sheets), **supervisor** (attendance on assigned sites only, never sees money).
- A supervisor sees only the projects you assign: **Users → Projects** on their row.
- To remove someone, press **Deactivate** on their row. Their sessions end at once. Users are never deleted, so the history stays complete.
- Another owner can also be added from the server: `dc exec api npm run -s create-owner -- <phone> "<name>"`.
- An owner who signs in through the urjaai SSO (no phone, no ERP password) is added with `link-sso-owner`: see [Owner sign-in through the urjaai SSO](#owner-sign-in-through-the-urjaai-sso).

## Lost phone or forgotten password

- **Lost phone (authenticator):** this turns off the code for that user and signs the user out; any already-open screen stops working within 15 minutes. They should set it up again (sign in, then My account, then Turn on two-step sign-in).

  ```sh
  dc exec api npm run -s reset-totp -- 9876543210
  ```

- **Forgotten password:** set a new one from the server. It asks for the new password twice and signs the user out; any already-open screen stops working within 15 minutes. Tell them the new password in person or by phone.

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

- **SSO_PROXY_SECRET** (the owner's urjaai SSO sign-in; do this if the vhost file, `deploy/.env` or a Caddy log may have leaked). Change it in `deploy/.env` **and** in `/etc/nginx/conf.d/erp.urjaai.in.conf`, reload nginx, restart the api, then end the owner's sessions:

  ```sh
  openssl rand -hex 32           # new value
  nano deploy/.env               # replace SSO_PROXY_SECRET
  sudo nano /etc/nginx/conf.d/erp.urjaai.in.conf   # same value in the X-SSO-Secret line
  sudo nginx -t && sudo systemctl reload nginx
  dc up -d api
  dc exec api npm run -s revoke-all-sessions
  ```

  Until both sides match, owner SSO sign-in fails (everyone else is unaffected).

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
3. If `deploy/.env` leaked, also change `POSTGRES_PASSWORD` (above), and `SSO_PROXY_SECRET` in `.env` and the nginx vhost (see Rotating secrets). The same goes if the vhost file or a Caddy log was shared: anyone with `SSO_PROXY_SECRET` and access to the host can sign in as the owner.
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

   Debian/Ubuntu's default cron ignores `CRON_TZ`; the timezone step (`timedatectl`) is what makes backups run at 02:00 IST.

   Create the log file once: `sudo touch /var/log/aghora-backup.log && sudo chown $USER /var/log/aghora-backup.log`.

The user that runs cron must be in the `docker` group (step 2 of the first deploy).

### Backup status in Settings

Every run of `deploy/backup.sh` ends by writing a status file through the api container, to `/data/files/_system/backup-status.json` on the files volume (the API reads it from `BACKUP_STATUS_FILE` if that is set). The owner sees it under **Settings → Backup**. The file holds only when the run finished, whether it worked, the size, whether the copy off the server was made, and the step a failed run stopped at. It holds no remote name, key, recipient or path. The files routes never serve it, and the files backup leaves `_system/` out.

| Settings says | Meaning | What to do |
| --- | --- | --- |
| **Good** | A backup finished within 36 hours and was copied off the server. | Nothing. |
| **On this server only** | The backup finished, but `BACKUP_REMOTE` is not set or rclone failed. | Set up or fix the off-site copy (step 3 above); read the log. |
| **Old** ("No backup for n hours") | The last good backup is more than 36 hours old. | Check cron and `/var/log/aghora-backup.log`. |
| **Failed** | The last run stopped at a step (database, files, check, save). | Read the log for that night and run `deploy/backup.sh` by hand. |
| **Not reported** | No status file yet (it appears after the first nightly run of this script), or it cannot be read. | Wait for the next run, or run `deploy/backup.sh` once. |

Settings never shows Good from the cron schedule alone, only from a run that reported success.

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
Then record the day under **Settings → Backup → Last restore drill**, so the owner can see when a backup was last proven.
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
- **Backups:** `tail /var/log/aghora-backup.log` should show "done" for last night. "FAILED" means no backup was made, or (when the line says "off-site copy") the local backup was saved but the off-site copy was not; read the line above it.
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
