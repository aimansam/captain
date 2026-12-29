# CI/CD with Captain

CI builds, tests, scans, signs and publishes immutable images. Captain shows what is running and what is vulnerable, and can be told by CI to check for image updates or to rebuild a project, with the same health check and rollback as a rebuild from the page.

## Recommended flow

1. Copy `docs/ci-template.yml` into your application repo as `.github/workflows/build.yml`.
2. Set `APP` and `IMAGE_NAME` (defaults to `ghcr.io/<owner>/my-app`), and replace the test step with your real test command.
3. Every push to `main` publishes `<image>:<git-sha>` plus an immutable digest in the workflow summary. Tags like `v1.2.3` publish semantic tags too.
4. Add Dependabot/Renovate to update base images and action versions via pull requests.
5. In Captain, pin compose files to immutable tags or digests and apply image updates through your CI/CD pipeline or compose. Captain's Updates tab only advises (newer builds and versions, the `latest` tag and compare scans), and its webhook can trigger a project rebuild with pull so the health check, rollback, Activity and notifications apply. App-patch builds should be moved into CI as a Dockerfile step that publishes a new digest instead of a long-lived local `-patched` image.

## Notify Captain from CI

Set `NOTIFY_WEBHOOK_URL` on Captain to receive JSON POST events for `job_failed`, `rollback`, `deploy_healthy` and `config_findings` (new high config findings), and for Captain itself `captain_update` (a new release is out), `captain_updated` and `captain_update_failed`.

To let CI trigger Captain directly, set `CAPTAIN_WEBHOOK_TOKEN` and call (timing-safe header check):

```bash
curl --cacert captain-ca.crt -X POST -H 'Content-Type: application/json' -H "X-Captain-Token: $TOKEN" \
  -d '{"action":"check"}' https://192.168.1.10:8787/api/webhooks/ci
# or pull and rebuild one project (project is required):
curl --cacert captain-ca.crt -X POST -H 'Content-Type: application/json' -H "X-Captain-Token: $TOKEN" \
  -d '{"action":"update","project":"my-app"}' https://192.168.1.10:8787/api/webhooks/ci
```

`captain-ca.crt` is Captain's certificate, from **Settings → Access**; without Captain's own HTTPS, use `http://` and leave `--cacert` out. Too many wrong tokens get a 429 (see [API tokens](settings.md#api-tokens-and-single-sign-on)).

`check` asks the registries for newer builds of every image in use. `update` pulls the project's images and rebuilds it (`docker compose pull` then `up -d`), with the health check. If the token is not configured the endpoint returns 404; a wrong token or read-only mode returns 403.

Set the token, and `NOTIFY_WEBHOOK_URL`, on the Settings page's **Notifications** tab (see [Settings](settings.md#webhooks)).

## Private registries

Captain pulls with its own Docker CLI environment (`HOME=/tmp`), so configure registry auth explicitly by mounting a read-only Docker config with credentials at `/auth/config.json` and setting `DOCKER_CONFIG=/auth` (Captain passes only that path to compose/copa child processes; other env secrets are not inherited). Alternatively use a credential helper available inside the container. Never bake registry tokens into images or logs; prefer short-lived tokens or a read-only pull token.

## Image patching vs CI rebuilds

- Prefer publishing a rebuilt image from CI whenever upstream/base packages or app libraries change.
- Use Captain's copa/app-patch flow only as a temporary mitigation for third-party images; patches are tracked in System → Activity with revert and rollback. See [Patching images](patching.md).
- Keep one patched tag per image (`<tag>-patched`); re-patch after upstream updates or revert before updating app-patched projects.
