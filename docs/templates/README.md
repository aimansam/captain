# Captain starter templates

These compose templates use safe defaults for Captain-managed hosts:

- Images pinned to explicit version tags or digests (replace placeholders before production).
- Localhost-only port bindings for admin/UIs; expose through a reverse proxy instead of `0.0.0.0`.
- Healthchecks so Captain's deploy health gate and rollback work.
- Named volumes, no privileged mode, no Docker socket mounts, and bounded logging.

Create a project from a template, replace the `IMAGE_TAG` placeholder with an explicit tag/digest, then add it to Captain and run a scan.

## Available

- `web-app/docker-compose.yml` — nginx reverse proxy + app service with healthchecks and localhost binding.
- `postgres/docker-compose.yml` — PostgreSQL with healthcheck, named volume and localhost binding.
- `uptime-kuma/docker-compose.yml` — single-service monitoring example with healthcheck and named volume.

After editing, validate with:

```bash
docker compose -f docker-compose.yml config
```
