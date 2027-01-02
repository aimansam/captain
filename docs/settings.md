# Settings and configuration

None of Captain's settings are required: it runs with none of them set. Most can be changed on the **Settings** page; the rest are environment variables on Captain's container.

- [The Settings page](#the-settings-page)
- [Users and roles](#users-and-roles)
- [First setup](#first-setup)
- [Captain's container](#captains-container)
- [Configuration reference](#configuration-reference)
- [API tokens and single sign-on](#api-tokens-and-single-sign-on)
- [Webhooks](#webhooks)

![Settings](settings.png)

## The Settings page

The **Settings** page (the gear icon, admins only) has six tabs:

| Tab | What's on it |
|---|---|
| **General** | Scans, Trivy database mirrors, release checks, how long Activity is kept, and **Run setup again** |
| **Patching** | The health check after updates, rebuilds and patch switches, when patched copies need attention, the free disk patching needs, BuildKit |
| **Access** | Captain's HTTPS certificate and how to trust it, the HTTPS cookie, the reverse proxy, the API tokens |
| **Users** | Who can sign in, and each one's [role](#users-and-roles) |
| **Notifications** | The notification webhook and the CI webhook token |
| **Container** | Captain's own port, address, HTTPS, mounted project folders and stacks folder, and the settings only changed on the host |

Each tab has its own address (`#/settings/patching`). Unsaved changes are kept when you switch tabs: a dot marks each tab that has some, and the bar at the bottom, there as soon as something is changed, saves or discards them all.

**Settings Captain uses straight away**, on the General, Patching, Access and Notifications tabs, need no restart. **Generate** makes an API or CI token in the browser: press **Copy**, keep it somewhere safe, then **Save**. A value saved here replaces the one in `.env` (it says **Set here** under the field, and **From .env** for one that comes from there; nothing means the default); **use .env** goes back to the `.env` value. Saved values live in Captain's data volume, not in backups. Secrets (tokens, the webhook address) are never shown again, only whether they are set. `READ_ONLY`, `POLICY_REQUIRE_HEALTH_CHECK` and the single sign-on settings are listed but changed only on the host, since turning them off from the page would undo their point. The HTTPS cookie can only be turned on from a page opened over HTTPS, so you can still sign in.

## Users and roles

Everyone signs in with a username and a password. You make your own account, an admin, on the first visit; add other people on **Settings → Users** with a username, a password of at least 8 characters and a role:

![Users](users.png)

| | Viewer | Operator | Admin |
|---|:---:|:---:|:---:|
| Containers, logs, ports, security, patches, disk, Activity and its export, backup download | see | see | see |
| Start, stop, restart, start on boot, rebuild, roll back | | yes | yes |
| Scan, check for updates, mark as reviewed | | yes | yes |
| Patch, switch, revert, clean up | | yes | yes |
| Compose files, reading them included (they can hold secrets) | | | yes |
| Settings, users, restoring a backup, updating Captain | | | yes |

- **Passwords**: each person changes their own by pressing their name at the top of the page; an admin can set a new one with **⋯ → Set a new password**. Either way that person's other browsers are signed out. Passwords are stored hashed (scrypt). Capitals in a username don't matter; in a password they do.
- **Changing a role, turning a user off or removing them works at once**, also where they're signed in now. You can't do that to your own account, and the last admin always stays one, so Captain can't end up with nobody in charge.
- **Who did what**: [Activity](features.md#system) and its JSON and CSV export name the user, API token or webhook behind each action. No name means Captain did it by itself, such as an automatic rollback.
- **Logs are visible to viewers**, and an app can print secrets there. An operator can stop anything, Captain's own container excepted. Every role covers all projects on the host.
- `READ_ONLY=true` comes first: then nobody changes anything, admins included.

Users live in Captain's data volume and are [not in backups](backup.md).

**Forgot your password?** Another admin can set a new one. If there is no other admin, get one on the host:

```bash
docker exec captain node src/reset-password.js        # or: ... reset-password.js sam
docker restart captain
```

It prints the username and a new password, which works after the restart.

**Updating from 0.15 or older**: the first time you open Captain it asks you to choose a username and enter the password you already use. That makes you the first admin; from then on you sign in with both and can add other people. `ADMIN_PASSWORD` is only read for this one step; after it you can delete it from `.env`. Don't know that password any more? `docker exec captain node src/reset-password.js sam`, then `docker restart captain`, makes the admin `sam` with a new one.

## First setup

A new install asks for the setup code from its log and the username and password you want: that makes the first admin. A guided setup follows: which projects Captain sees, scans and Captain updates, the reverse proxy and how Captain is reached, then a summary. **Skip setup** closes it for good, and **Run setup again** on the General tab opens it again. `install.sh` stays the way to get Captain running; the setup takes over from there.

## Captain's container

The **Container** tab changes the port, the address Captain listens on (every address, only this host, or one address), whether it serves [HTTPS](install.md#https) with its own certificate, which compose project folders are mounted (every project found, chosen ones, or none), the stacks folder and whether compose files can be edited. These are fixed when Captain's container is made, so they work only for an install made by [`install.sh`](install.md#install-with-the-script), whose files Captain can rewrite the same way.

**Review change** shows the `.env` lines and the compose file diff; **Apply** writes both (keeping a copy of each next to them) and recreates Captain through the same helper container as [updates](install.md#updating-captain), which puts both copies back if Captain doesn't come up healthy within 90 seconds. After a new port, address or a switch between http and https, open Captain at the new address and press **Keep** within 3 minutes; otherwise it goes back to the previous settings by itself. Running `install.sh` again later keeps what you set here.

## Configuration reference

Variables go in Captain's `.env` (next to its compose file) or straight in the compose file's `environment:` list. The repo's `docker-compose.yml` lists every variable below, each passed on only when `.env` sets it; with a compose file of your own, add the ones you use to its `environment:` list. A value saved on the Settings page takes the place of the `.env` value. The **Tab** column says where a setting is on the Settings page; *host* means it is only changed on the host.

With `install.sh`, add a variable to the `.env` in Captain's folder (`/opt/captain`) and run `docker compose up -d` there, or run `install.sh` again. Its compose file passes every variable below on from `.env` (one that isn't in `.env` isn't passed at all, so Captain uses its default), and the Settings page keeps it when it changes Captain's container. `install.sh`, Captain's updates and the Settings page read only the `.env`, never a variable exported in your shell (a plain `docker compose up -d` would use one, so don't export Captain's variables there). An install made by the 0.14.6 script or older has a compose file without these variables: run `install.sh` again once.

```bash
cd /opt/captain
echo "CAPTAIN_SSO_HEADER='X-Forwarded-User'" >> .env
docker compose up -d
```

### Access and sign-in

| Variable | Default | Tab | Description |
|---|---|---|---|
| `SESSION_SECRET` | generated | host | Key that signs sessions. Captain makes one on its first start and keeps it in `/data`, so sessions survive restarts. Set it (`openssl rand -hex 32`) only to choose your own. |
| `HTTPS` | `false` (`true` with `install.sh`) | Container | Serve HTTPS on `PORT` with Captain's own certificate; plain http from other machines is redirected. See [HTTPS](install.md#https). |
| `HTTPS_HOSTS` | none | host | The names and addresses Captain's certificate is made for, comma-separated, besides `localhost` and `127.0.0.1`. `install.sh` writes this host's LAN address and name here on every run. |
| `HTTPS_EXTRA_HOSTS` | none | host | More names for the certificate, e.g. a DNS name you gave the host (`install.sh --https-host`). |
| `HTTPS_CERT_FILE`, `HTTPS_KEY_FILE` | none | host | Your own certificate and key (PEM, paths inside the container) instead of Captain's own. Read again twice a day. |
| `SECURE_COOKIE` | `false` | Access | Set `true` when a reverse proxy or tunnel serves Captain over HTTPS. Not needed with `HTTPS=true`: the cookie is secure anyway, and the page shows it as on. |
| `TRUST_PROXY` | `false` | Access | Set when Captain is behind a reverse proxy, so login rate limiting sees each client's address: `1` (one proxy in front), `loopback`, or the proxy's address or subnet. [Single sign-on](#api-tokens-and-single-sign-on) needs the address or subnet. Leave it unset if Captain is reached directly, or the client address could be faked. |
| `READ_ONLY` | `false` | host | View-only mode: every action and cleanup is disabled, and Captain only reads from Docker, also when it starts and on its own timers. The Settings page's **Container** tab is empty then, as reading those settings takes a helper container. |

### Compose projects

| Variable | Default | Tab | Description |
|---|---|---|---|
| `COMPOSE_EDIT` | `false` (`true` with `install.sh`) | Container | Let admins edit, create and delete compose projects in Captain. The project folders must be mounted without `:ro`. See [Compose projects](compose.md). |
| `COMPOSE_ROOT` | none (`/opt/stacks` with `install.sh`) | Container | Stacks folder for projects created in the Compose tab, e.g. `/opt/stacks`. Mount it at the same path, writable. |

### Scanning

| Variable | Default | Tab | Description |
|---|---|---|---|
| `SCAN_INTERVAL_HOURS` | `24` | General | Scan images again when their last scan is N hours old, since new vulnerabilities come out every day. `0` = only new images, and when you press Scan. Before 0.19 the default was `0`, and compose files written then still pass that: see [Scheduled scans](security.md#scheduled-scans). |
| `IMAGE_UPDATE_CHECK_HOURS` | `24` | General | Ask each image's registry for newer builds and versions when its last check is N hours old. It only looks: nothing is pulled or updated. `0` = only when you press **Check for updates**. |
| `TRIVY_DB_REPOSITORY` | Trivy default | General | Mirror for the vulnerability database, e.g. `public.ecr.aws/aquasecurity/trivy-db`. |
| `TRIVY_JAVA_DB_REPOSITORY` | Trivy default | General | Mirror for Trivy's Java database. |

### Captain updates

| Variable | Default | Tab | Description |
|---|---|---|---|
| `UPDATE_CHECK` | `true` | General | Ask GitHub about twice a day whether a new Captain release is out, and the registry whether Captain's tag has a newer build. `false` asks only when you press **Check now**. See [Updating Captain](install.md#updating-captain). |
| `CAPTAIN_VERSION` | `latest` | host | `install.sh` installs only: the image tag Captain runs, in its `.env`. **Update** on the System page changes it when you confirm. |

### Patching, updates and rebuilds

| Variable | Default | Tab | Description |
|---|---|---|---|
| `DEPLOY_HEALTH_CHECK` | `true` | Patching | After updates, rebuilds and patch switches, new containers must keep running for 20 seconds and pass their healthcheck, or the previous images come back. |
| `DEPLOY_HEALTH_TIMEOUT_SEC` | `90` | Patching | How long to wait for healthchecks (10 to 3600 seconds). |
| `POLICY_REQUIRE_HEALTH_CHECK` | `false` | host | Keep the health check on even if `DEPLOY_HEALTH_CHECK` is `false`. |
| `PATCH_MAX_AGE_DAYS` | `30` | Patching | Patched copies older than this need attention on the Patch page (`0` never warns about their age). |
| `MIN_FREE_DISK_MB` | `2048` | Patching | Refuse to patch or rebuild below this free disk space (`0` turns the check off). |
| `COPA_BUILDKIT_ADDR` | Docker's BuildKit | Patching | BuildKit address for **Patch**, for Docker setups without the containerd image store, e.g. `docker-container://buildkitd` or `tcp://buildkitd:1234`. |
| `ROLLOUT_ONE_BY_ONE` | `false` | host | Recreate multi-service projects one service at a time, in `depends_on` order, waiting for each to be healthy. |
| `ROLLOUT_WAIT_TIMEOUT_SEC` | `120` | host | How long `ROLLOUT_ONE_BY_ONE` waits for each service. |
| `DOCKER_CONFIG` | none | host | A read-only folder holding a `config.json` with registry credentials, mounted at the same path in Captain, for private registry pulls by compose and copa. See [Private registries](ci-cd.md#private-registries). |
| `CAPTAIN_ENVIRONMENTS` | none | host | Labels projects with an environment for the promote and rollback API, e.g. `prod:shop,api;staging:dev-shop`. |

### Activity

| Variable | Default | Tab | Description |
|---|---|---|---|
| `ACTION_HISTORY_MAX` | `200` | General | Actions kept in **System → Activity** (10 to 10000). |
| `ACTION_HISTORY_DAYS` | `90` | General | Days an action is kept (1 to 3650). |

### Notifications, tokens and single sign-on

| Variable | Default | Tab | Description |
|---|---|---|---|
| `NOTIFY_WEBHOOK_URL` | none | Notifications | Gets a JSON POST for failed actions, rollbacks, new high config findings and new Captain versions. See [Webhooks](#webhooks). |
| `CAPTAIN_WEBHOOK_TOKEN` | none | Notifications | Lets CI call `/api/webhooks/ci` with the header `X-Captain-Token`. |
| `CAPTAIN_ADMIN_TOKEN` | none | Access | API token with every permission. |
| `CAPTAIN_OPERATOR_TOKEN` | none | Access | API token for actions, but no restore and no compose files. |
| `CAPTAIN_VIEWER_TOKEN` | none | Access | Read-only API token. |
| `CAPTAIN_SSO_HEADER` | none | host | The header a trusted proxy puts the signed-in user in, e.g. `X-Forwarded-User`. |
| `CAPTAIN_SSO_TRUST_PROXY` | `false` | host | Set `true` to trust that header when it comes from the proxy's address (`TRUST_PROXY`). |
| `CAPTAIN_SSO_ROLE` | `viewer` | host | The role single sign-on users get: `viewer`, `operator` or `admin`. |

### Development

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8787` | Port inside the container. With `install.sh`, `PORT` in its `.env` is the port on the host instead, and Captain listens on 8787 inside. |
| `DEMO` | `false` | Serve fake data instead of talking to Docker. |

## API tokens and single sign-on

API automation can authenticate with `Authorization: Bearer <token>`, using `CAPTAIN_VIEWER_TOKEN` (read-only), `CAPTAIN_OPERATOR_TOKEN` (actions, no restore and no compose files) or `CAPTAIN_ADMIN_TOKEN` (all). **Generate** on the Access tab makes one. The tokens' roles are the same as [a user's](#users-and-roles). In Activity a token shows as, for example, `operator API token`.

```bash
curl --cacert captain-ca.crt -H "Authorization: Bearer $CAPTAIN_VIEWER_TOKEN" https://192.168.1.10:8787/api/containers
```

`captain-ca.crt` is Captain's certificate, from **Settings → Access**. Use `https://` when Captain serves [HTTPS](install.md#https): it answers `http://` with a redirect, after the token was already sent unencrypted. API paths are exact: lower case, with no slash at the end.

Use long random tokens, as **Generate** makes them. After 10 different wrong tokens within 15 minutes, Captain answers every token from that address with 429 until the 15 minutes are over (signing in with a password still works). A script that keeps sending one old token doesn't trigger it.

Single sign-on through an OIDC proxy (Authelia, oauth2-proxy and the like) works by setting `CAPTAIN_SSO_HEADER` (e.g. `X-Forwarded-User`), `CAPTAIN_SSO_TRUST_PROXY=true`, `TRUST_PROXY` and `CAPTAIN_SSO_ROLE`. Everyone who signs in this way gets that one [role](#users-and-roles); choose who may sign in at the proxy. Activity shows their name with `(SSO)`.

- **`TRUST_PROXY` must be the proxy's address or subnet**, as Captain sees it (or `loopback`). Captain ignores the header from any other address. A hop count (`1`) or `true` doesn't say which address the proxy has, so single sign-on stays off with those. When Captain ignores the header, its log says why and which address it came from.
- **The proxy must remove that header from what clients send** and set it itself, or a client could sign in as anyone through the proxy.
- **Name only the proxy, not a whole network**: everything at an address in `TRUST_PROXY` can sign in as anyone. If the proxy is a container on the same host, put both on one Docker network and give the proxy a fixed address there. Connections through Captain's published port can all appear to come from the Docker network's gateway, so don't put the gateway's address in `TRUST_PROXY`.

Usernames and passwords keep working when you open Captain directly.

## Webhooks

- `NOTIFY_WEBHOOK_URL` gets a JSON POST for `job_failed`, `rollback`, `deploy_healthy` and `config_findings` (new high [config findings](security.md#config-checks) on running containers: `findings` lists `container`, `check`, `title`, `severity` and `detail`), and for Captain itself `captain_update` (a new release is out), `captain_updated` and `captain_update_failed`.
- `CAPTAIN_WEBHOOK_TOKEN` lets CI ask Captain to check for image updates or rebuild a project. See [CI/CD](ci-cd.md#notify-captain-from-ci).
