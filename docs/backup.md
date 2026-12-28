# Backup and restore

Captain keeps its state in `/data`, the volume mounted there: `captain_captain-data` for an `install.sh` install. `docker inspect captain --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}'` prints its name.

| Store | Contents |
|---|---|
| `captain.db` | SQLite state (via Node's built-in `node:sqlite`): applied patches, OS/app patch records, scan results, scan history and action history. Legacy `applied-patches.json`, `patches.json`, `app-patches.json`, `scan-results.json`, `scan-history.json` and `action-history.json` files are imported once on startup. |
| `deploys.json` | Latest deploy record per project (previous/current images and digests) |
| `rebuild-jobs.json`, `score-history.json`, `config-review.json` | Jobs, scores and review notes |

## From the System page

**System → Backup → Download backup** saves the same JSON file as the API below. **Restore…** reads a backup file, shows what it holds (its date and each kind of record with how many entries) and replaces Captain's records only after you confirm; it offers to download the current state first. Restoring needs an admin and is refused in read-only mode, and Captain needs a restart afterwards. Containers, images and compose files are never touched by a restore.

## API export/import

```bash
# Save a JSON backup (requires a logged-in Captain session cookie)
curl -b cookies.txt http://captain:8787/api/system/backup > captain-backup.json

# Restore (stops writes in read-only mode; restart Captain afterwards to reload state)
curl -b cookies.txt -X POST -H 'Content-Type: application/json' \
  --data @captain-backup.json http://captain:8787/api/system/restore
```

The backup format is versioned (`format: "captain-backup"`, `version: 1`) and keeps the JSON file names: SQLite-backed documents are exported as `applied-patches.json`, `patches.json`, `app-patches.json`, `scan-results.json`, `scan-history.json` and `action-history.json`. Only the allow-listed state above is included. Login attempts, credentials and Trivy data are never exported, and neither are settings saved on the Settings page (tokens among them), the password set in Captain, [users](settings.md#users-and-roles) and their passwords, the kept session key, the setup code, a container settings change in progress or the first-setup flag: after a restore on a new host, sign in with `ADMIN_PASSWORD` or the new setup code from `docker logs captain`, and add the users again. Restore validates the format/version, writes allow-listed files atomically, updates the SQLite documents, and returns `restartRequired: true`.

Action history keeps only active (`queued`/`running`) actions deduplicated by action key; corrupt rows in `captain.db` are skipped when loading so the rest of the history and the console still load.

## Host-level backup

For a full backup including Docker metadata and the Trivy database, back up the host data directory/volume (for example `/var/lib/docker/volumes/captain_captain-data/_data`) while Captain is stopped, then restore it at the same path and start Captain. Stop Captain before copying `captain.db` so its WAL (`captain.db-wal`/`-shm`) is checkpointed. This is also the migration path between hosts.
