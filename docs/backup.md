# Backup and restore

Captain keeps its state in `/data` on the host (by default the `docker-captain_captain-data` volume):

| File | Contents |
|---|---|
| `applied-patches.json` | Applied patches, backup tags and original image digests |
| `patches.json` | Copa patch use/cache records |
| `deploys.json` | Latest deploy record per project (previous/current images and digests) |
| `action-history.json` | Recent actions and retention history |
| `auto-update.json`, `rebuild-jobs.json`, `scan-results.json`, `scan-history.json`, `score-history.json`, `config-review.json` | Schedules, jobs, scans, scores and review notes |

## API export/import

```bash
# Save a JSON backup (requires a logged-in Captain session cookie)
curl -b cookies.txt http://captain:8787/api/system/backup > captain-backup.json

# Restore (stops writes in read-only mode; restart Captain afterwards to reload state)
curl -b cookies.txt -X POST -H 'Content-Type: application/json' \
  --data @captain-backup.json http://captain:8787/api/system/restore
```

The backup format is versioned (`format: "captain-backup"`, `version: 1`). Only the allow-listed state files above are included; login attempts, credentials and Trivy data are never exported. Restore validates the format/version, writes allow-listed files atomically, and returns `restartRequired: true`.

## Host-level backup

For a full backup including Docker metadata and the Trivy database, back up the host data directory/volume (for example `/var/lib/docker/volumes/docker-captain_captain-data/_data`) while Captain is stopped, then restore it at the same path and start Captain. This is also the migration path between hosts.
