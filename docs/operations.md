# Backups, restore and upgrades

How to back up and restore Mailcubby's data directory, keep the app key safe, recover from a lost key, and upgrade between versions.

Back to the [README](../README.md).

## Backups and restore

All persistent state lives inside `MAILCUBBY_DATA_DIR` (`/data` in Docker):

- `app.db` (plus `app.db-wal` and `app.db-shm`): SQLite database (users, projects, message metadata, FTS5 index, encrypted SMTP credentials, audit log).
- `blobs/`: zstd-compressed raw `.eml.zst` files.
- `app.key` (local mode only): auto-generated encryption key.

### Offline backup (simplest)

Stop Mailcubby and archive the data directory (Compose names the volume `mailcubby_mailcubby-data` after the project name `mailcubby` set in `deploy/compose.server.yml`):

```sh
docker compose -f deploy/compose.server.yml stop mailcubby
docker run --rm -v mailcubby_mailcubby-data:/data:ro -v "$PWD:/backup" alpine:3.21 \
  tar -czf "/backup/mailcubby-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" -C /data .
docker compose -f deploy/compose.server.yml start mailcubby
```

### Online backup (without downtime)

SQLite runs in WAL mode, so never copy `app.db` with `cp` while Mailcubby is running. Use `mailcubby backup` (which runs SQLite's online `VACUUM INTO` and works inside the distroless Docker image without `sqlite3` or a shell), then copy `blobs/`.

With Docker Compose (streams `app.db` to the host with no extra bind mount, then archives `blobs/` from the volume):

```sh
mkdir -m 0700 -p /backups/mailcubby
(umask 077 && docker compose -f deploy/compose.server.yml exec -T mailcubby \
  /mailcubby backup --out - > /backups/mailcubby/app.db)
docker run --rm -v mailcubby_mailcubby-data:/data:ro -v /backups/mailcubby:/backup alpine:3.21 \
  tar -cf /backup/blobs.tar -C /data blobs
```

With the standalone binary (or a bind-mounted data directory):

```sh
mkdir -m 0700 -p /backups/mailcubby
mailcubby backup --data-dir /path/to/data --out /backups/mailcubby/app.db
rsync -a /path/to/data/blobs/ /backups/mailcubby/blobs/
```

`mailcubby backup --out <path>` writes atomically with mode `0600` and refuses to overwrite an existing file unless `--overwrite` is passed. Because `blobs/` already holds zstd-compressed `.eml.zst` files, plain `tar -cf` avoids spending CPU re-compressing them.

To restore, stop Mailcubby, replace `app.db` (remove any old `app.db-wal`/`app.db-shm`) and `blobs/` with permissions owned by UID `65532` (in Docker), and start Mailcubby again.

> **Important:** Back up `MAILCUBBY_APP_KEY` separately from `app.db` (for example in your password manager or secret store). Without the original `MAILCUBBY_APP_KEY`, existing encrypted SMTP credentials cannot be decrypted after a restore.

### Wrong or lost `MAILCUBBY_APP_KEY`

`MAILCUBBY_APP_KEY` encrypts only the SMTP credential passwords. If Mailcubby starts with a different key (a typo in `.env`, a regenerated key, a volume moved to another host), it still starts, but:

- the startup log shows `ERROR "N of M SMTP credentials cannot be decrypted with MAILCUBBY_APP_KEY"`;
- SMTP AUTH with those credentials gets `454 4.7.0` (temporary), so well-behaved senders queue and retry instead of dropping mail, and these attempts do not count towards the brute-force lockout;
- revealing or copying such a password in the UI shows a clear error (`409 conflict`) instead of the password.

To recover:

1. **Restore the original key** if you still have it, and restart. Everything works again, including mail queued by senders.
2. **Only if the original key is lost**, rotate each affected credential (project settings, SMTP credentials, Rotate) and update the new password in the applications that use it. Rotation encrypts with the current key. Do not rotate while the original key may still turn up: credentials rotated under the new key stop working if you later restore the old one.

Keep the key in your secret store next to the backup of `app.db`.

> **Durability note:** SQLite uses `WAL` with `synchronous=NORMAL`. Every SMTP `250 OK` message survives an application crash, though a sudden host power loss may lose the most recently committed transactions.

## Upgrades

Database migrations are embedded in the binary and run automatically on startup.

1. Back up `MAILCUBBY_DATA_DIR` before upgrading.
2. Pull the new image (or replace the binary) and restart. If you pinned `MAILCUBBY_VERSION` in `deploy/.env`, change it first:

   ```sh
   docker compose -f deploy/compose.server.yml pull mailcubby
   docker compose -f deploy/compose.server.yml up -d mailcubby
   ```

3. Inspect migration state at any time without starting the server:

   ```sh
   docker compose -f deploy/compose.server.yml exec mailcubby /mailcubby migrate status
   ```

Downgrades across schema versions are not supported; restore from the pre-upgrade backup if you need to roll back.
