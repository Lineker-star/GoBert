# Database backup

`.github/workflows/backup.yml` runs every day at 02:15 (Cameroon) and can be started by hand
(GitHub → Actions → backup → Run workflow). It never runs on a pull request.

Each run:
1. dumps the roles, the schema and the data of the production database;
2. **restores them into an empty Supabase** of the same Postgres version on the GitHub machine and
   checks that every table has the same number of rows (no row content is printed);
3. encrypts the dump with GPG (AES-256) and deletes the readable copy;
4. keeps the encrypted file for 7 days (Actions → the run → Artifacts → `gobert-db-backup`).

## One-time setup (owner only)

In GitHub → Settings → Secrets and variables → Actions → New repository secret:

| Name | Value |
| --- | --- |
| `SUPABASE_DB_URL` | Supabase → Project Settings → Database → Connection string → **Session pooler** (GitHub machines cannot reach the direct IPv6 address). Replace `[YOUR-PASSWORD]` with the database password. |
| `BACKUP_PASSPHRASE` | A long passphrase (at least 24 characters), also saved in your password manager. **Without it a backup cannot be opened.** |

Then run the workflow once by hand and check that the "Compare row counts" step passes.

## Download one copy each week

Download the artifact from the latest successful run and keep it somewhere safe outside GitHub
and Supabase. To open it (Windows: Git Bash, or install Gpg4win):

```bash
gpg --decrypt gobert-db-YYYYMMDD-HHMM.tar.gz.gpg | tar -xz
```

## Not covered

- **Files** (identity documents in `provider-docs`, photos in `public-media`) are not in the
  database dump. They need a separate encrypted copy (planned in the resilience phase).
- While this repository is **public**, any signed-in GitHub user can download the encrypted
  artifact; its safety then rests entirely on the passphrase. Row counts are only printed in the
  logs while the repository is private.
