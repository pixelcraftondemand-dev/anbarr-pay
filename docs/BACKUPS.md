# Database backups

Every night at 01:17 (Freetown time) GitHub Actions copies the wallet database
(`.github/workflows/nightly-backup.yml`), locks the copy with `BACKUP_PASSPHRASE`
and keeps it for 30 days under **Actions → Nightly database backup → (a run) → Artifacts**.
If a night fails, GitHub emails the repository owner.

## One-time setup

In GitHub: **repository → Settings → Secrets and variables → Actions → New repository secret**.
Add five secrets. The first four use the same values as the matching `SQL_*` settings in Vercel.

| Secret | Value |
|---|---|
| `BACKUP_SQL_HOST` | same as `SQL_HOST` |
| `BACKUP_SQL_USER` | same as `SQL_USER` |
| `BACKUP_SQL_PASSWORD` | same as `SQL_PASSWORD` |
| `BACKUP_SQL_DB_NAME` | same as `SQL_DB_NAME` |
| `BACKUP_PASSPHRASE` | a new passphrase of 20+ characters, kept in a password manager |

Without the passphrase the backups cannot be opened, by anyone. Do not lose it.
Then run it once by hand: **Actions → Nightly database backup → Run workflow**.

## Restoring

1. Download the artifact from the run you want and unzip it.
2. Unlock it: `gpg --decrypt anbarr-pay-YYYY-MM-DD.dump.gpg > backup.dump` (asks for the passphrase).
3. Restore into an **empty** database (a new Supabase project, or after confirming the old data is gone),
   using the Postgres 17 tools and the database's session connection (port 5432):
   `pg_restore --no-owner --no-privileges --dbname "<connection string>" backup.dump`
4. Point the `SQL_*` settings in Vercel at that database and redeploy. Keep `ANBARR_MASTER_KEY`
   unchanged: the stored data can only be read with the same key.
