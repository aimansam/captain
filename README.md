<div align="center">

# ⚓ Captain

**Secure your Docker containers: audit risky settings, scan images for vulnerabilities, and manage everything from one small dashboard.**

Captain scores how secure your setup is, shows which containers are misconfigured or exposed and which images carry known vulnerabilities, and tells you what to fix first. Then it lets you fix things from the same page: copy the compose change (or review and save it in the built-in compose editor), update or patch an image, start, stop and rebuild, and clean up with a preview of exactly what will be removed.

[![CI](https://github.com/aimansam/captain/actions/workflows/ci.yml/badge.svg)](https://github.com/aimansam/captain/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/aimansam/captain)](https://github.com/aimansam/captain/releases)
[![Image](https://img.shields.io/badge/image-ghcr.io%2Faimansam%2Fcaptain-2496ED?logo=docker&logoColor=white)](https://github.com/aimansam/captain/pkgs/container/captain)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![Captain demo](docs/demo.gif)

</div>

## Quick start

Run this on the Linux machine whose containers you want to watch (needs Docker and Compose v2):

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh
```

It writes `docker-compose.yml` and a short `.env` (only Captain's container settings: port, address, mounted folders) to `/opt/captain` (`~/captain` when not root), starts Captain and prints the address and a one-time **setup code**. Open the address, enter the code and pick your password: no password to read out of a file. Everything is on by default: it finds the folders of your compose projects (from the containers on the host) and mounts each at the same path, and creates a stacks folder for new projects (`/opt/stacks`, `~/stacks` when not root), so [Rebuild](#enabling-rebuild) and the [Compose tab](#compose-projects) work straight away. Run it again after adding a compose project to mount its folder too. If your user can't use Docker, pipe it to `sudo sh` instead. Captain updates itself from its System page (see [Updating Captain](#updating-captain)); running the script again also upgrades it, and keeps your settings. Options go after `sh -s --`:

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh -s -- --port 9000 --bind 127.0.0.1
```

| Option | What it does |
| --- | --- |
| `--dir DIR` | Where to keep the compose file and `.env` |
| `--port PORT` | Port to serve on (default `8787`) |
| `--bind ADDRESS` | Only listen on this address, e.g. `127.0.0.1` (default: all; `--bind all` resets it) |
| `--password PASS` | Set the password up front (`ADMIN_PASSWORD` in `.env`) instead of picking it on the first visit |
| `--version TAG` | Run a specific release, e.g. `0.2.0` (default `latest`) |
| `--read-only` | View-only dashboard |
| `--stacks DIR` | Mount only this folder of compose projects instead of finding them (by default the folders of the host's compose projects and the folders they build from); repeatable. `--stacks auto` goes back to finding them, `--stacks none` mounts none |
| `--compose-root DIR` | Folder for projects created in the Compose tab (default `/opt/stacks`, `~/stacks` when not root); `--compose-root none` turns it off |
| `--no-compose-edit` | Mount the project folders read-only: view and Rebuild, but no editing in Captain (`--compose-edit` turns it back on) |

To remove it, run the uninstall script. It removes Captain's container, network, image and the folder the install script made, and asks before deleting its data volume. A folder the install script didn't create, such as a git clone, is left alone, and so are your other containers.

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/uninstall.sh | sh
# no questions: add  -s -- --yes   (and --purge to delete the data volume too)
```

Prefer to read a script before running it? Download it first (`curl -fsSLO …/install.sh`), then run `sh install.sh --help`.

Or run it with plain Docker:

```bash
docker run -d --name captain --restart unless-stopped \
  -p 8787:8787 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v captain-data:/data \
  ghcr.io/aimansam/captain:latest
```

No `.env` or password is needed. On its first start Captain prints a one-time setup code in its log:

```bash
docker logs captain    # Setup code: ABCD-EFGH-JKMN  (open Captain and enter it to pick your password)
```

Open <http://localhost:8787>, enter the code and pick your password; a short guided setup follows. The code works once, and only someone who can read Captain's log has it. After 5 wrong tries Captain replaces it and prints the new one in its log (`docker logs captain` again), so it can't be guessed. That way nobody who reaches the page first can take it over. Works on amd64 and arm64 (Raspberry Pi included).

Want to look around first? Run it with fake data, no Docker access needed:

```bash
docker run --rm -p 8787:8787 -e DEMO=true ghcr.io/aimansam/captain:latest   # password: demo
```

<details>
<summary>Docker Compose</summary>

```yaml
services:
  captain:
    image: ghcr.io/aimansam/captain:latest
    container_name: captain
    restart: unless-stopped
    ports:
      - "8787:8787"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - captain-data:/data          # vulnerability database and scan results (optional)

volumes:
  captain-data:
```
</details>

## Features

- **Dashboard**: the page Captain opens on. The host's figures (running containers, CPU and memory with a 10-minute trend, free disk, security score, updates) sit above one **Needs attention** list of everything that needs you, worst first: unhealthy, restarting or crashed containers, low disk, risky settings, fixable critical vulnerabilities, patched images in trouble, port conflicts, failed actions, a new Captain version, images to patch, update, scan or review. Each line links straight to its fix. Beside it: the busiest containers by CPU and memory, compose projects at a glance, the score trend and recent activity.
- **Security score**: one number out of 100, with a grade from A to F, that sums up container settings, vulnerabilities, updates and the Docker daemon. It shows a 60-day trend and a **Fix first** list of what costs the most points, each with a link to the fix. See [Security score](#security-score).
- **Security checks**: reviews every container's configuration (privileged, Docker socket mounted, host network, database ports open to the network, root user, no limits...) and the Docker daemon, with a fix hint for each finding. Containers with a high or medium finding get a badge right on the dashboard. See [Security checks](#security-checks).
- **Vulnerability scan**: scans the images your containers actually use for known CVEs with [Trivy](https://github.com/aquasecurity/trivy). Images are sorted by what to fix first, weighed by how reachable their containers are. Findings are split into system packages and app libraries, can be filtered by severity, kind or "fixable only", and link out to each CVE.
- **Fix guidance**: each config finding comes with the exact compose change for that service (or the `docker run` flags), ready to copy. Each image shows whether a newer build or version exists, what it would fix before you pull it, a one-click update for compose projects, and which packages to upgrade. When no newer build exists yet, **Patch** upgrades the image's system packages in place with [copa](https://github.com/project-copacetic/copacetic) and stacks the app-library upgrades on top in one combined patched copy. A patched copy can be switched in one click (retag + recreate) and reverted again; Captain also tracks what was fixed and what is new since your last review or scan.
- **Live overview**: one table of every container with its published ports, status, CPU and memory, grouped by compose project and refreshed every 3 seconds. Click a container for its details drawer: network use, every port, start on boot, security findings and logs.
- **One-click control**: start, stop and restart any container from its row (on hover or the **⋯** menu) or its drawer. Stopping Captain itself is blocked.
- **Compose projects**: containers are grouped by project, with **Start all** and **Stop all** in each project's **⋯** menu. Down only stops containers; nothing is removed. Stop also covers containers stuck restarting or paused, and the **Running** filter lists them, as `docker ps` does.
- **Rebuild a project**: one click runs `docker compose up -d --build` with live output, optionally pulling newer images first. Containers whose image or settings changed are recreated; volumes are kept. See [Enabling Rebuild](#enabling-rebuild).
- **Compose projects**: the **Compose** tab lists every compose project, and lets you create one (blank or from a starter template), deploy, start, stop, rebuild and delete it. Its compose files and `.env` are edited with a reviewed diff, a `docker compose config` check, history and undo, and a rebuild that puts the old file back if it fails. **Show fix** and the Update tab can open the editor with the change already made. A project whose compose files were moved or deleted can be **adopted**: Captain writes a new compose file from what its containers run. See [Compose projects](#compose-projects).
- **Auto-start switch**: choose per container whether it comes back after a reboot or Docker restart (`unless-stopped` vs `no`).
- **Cleanup with a preview**: see stopped containers, unused images, dangling images, build cache, unused networks and unused volumes, then tick exactly what to remove. Containers and volumes are grouped by compose project, biggest volumes first, with leftover anonymous volumes in a group of their own. Only containers that are safe to drop are pre-selected: stopped 7+ days, part of a compose project (so compose can recreate them) and holding no data outside a volume. Ones that do hold data are flagged with how much. **Unused images and volumes are never pre-selected**, because deleting a volume destroys its data. Running containers, images in use and in-use volumes are refused, and the result shows the space freed per type. Open it from the containers toolbar or the System page.
- **Updates itself**: Captain checks GitHub for new releases and shows a badge on the System icon when one is out. **Update** on the System page installs it without a shell: a short-lived helper container pulls the new image, recreates Captain with the same settings and puts the previous version back if the new one isn't healthy. An optional switch does this automatically at an hour you pick. See [Updating Captain](#updating-captain).
- **Settings page and first setup**: change Captain's settings, its sign-in password, and (for `install.sh` installs) its own port, address and mounted project folders from the browser, no shell or `.env` editing needed. A new install opens a short guided setup after the first sign-in. See [Settings](#settings).
- **System page**: what Docker's disk use is made of (images, volumes, build cache, containers) and the free space Captain needs to patch or rebuild, the Docker host (version, kernel, seccomp, AppArmor, rootless, storage driver), Captain's own version and those of Trivy and copa, **Download backup** and **Restore** with a preview, and the **Activity** of every update, rebuild, patch, compose edit and cleanup, filterable and exportable as JSON or CSV.
- **Open vs internal ports**: each row shows the published ports, and the drawer shows two labelled groups. **Open** ports are published on the host, so you can reach them from your network (click one to open it); a lock marks ports open only to the Docker host. **Internal** ports are what the container listens on inside Docker; one that isn't open can only be reached by other containers on the same network. Ranges are collapsed and UDP is marked. The **Ports** page lists every open port in one table sorted by port number (`53/udp` for UDP), with an **Internal only** section below it; chips filter it to ports open to all networks, to this machine only, or to **Conflicts** (ports wanted by two containers, also flagged in a banner). It tells you when a port number is free, names containers on the host network (whose ports Docker can't list), and opens a container's drawer when you click its row.
- **Logs**: the last 200 lines of any container, in its drawer next to the list.
- **Search and filter** by name, image, project or port number (`8080`, `53/udp`). **Search** in the header (⌘K, Ctrl+K or `/`) jumps to any container, compose project, image or page from anywhere; a port number finds the container that publishes it.
- **Light, dark or system theme**: switch with the button in the top bar; your choice is remembered.
- **Text size**: the **Aa** button in the top bar makes text smaller or bigger (Compact, Default, Large, Larger), and is remembered per browser. The interface uses the bundled Inter font ([SIL OFL 1.1](web/src/assets/fonts/Inter-LICENSE.txt)).
- **Light**: one small container, no external database (state is in a bundled SQLite file), no agent.

| Dashboard: what needs you, worst first | Containers |
|---|---|
| ![Dashboard](docs/dashboard-dark.png) | ![Containers](docs/containers.png) |
| **Container details and logs** | **Security score** |
| ![Logs](docs/logs.png) | ![Security score](docs/security-score.png) |
| **Config check fix** | **Vulnerability scan** |
| ![Security checks](docs/security.png) | ![Vulnerabilities](docs/vulnerabilities.png) |
| **Patch** | **Compose projects** |
| ![Patch](docs/patch.png) | ![Compose projects](docs/compose.png) |
| **Compose editor: review before saving** | **Ports** |
| ![Compose editor](docs/compose-editor.png) | ![Ports](docs/ports.png) |
| **Cleanup preview** | **Rebuild with live output** |
| ![Cleanup](docs/cleanup.png) | ![Rebuild](docs/rebuild.png) |
| **System: disk, Docker, updates, backup, activity** | **Settings: General, Patching, Access, Notifications, Container** |
| ![System](docs/system.png) | ![Settings](docs/settings.png) |

## Where it fits

Plenty of good Docker tools exist. Captain aims at a specific gap: seeing and fixing container security issues without leaving a small, day-to-day dashboard.

| Tool | Best for |
|---|---|
| **Captain** | Finding risky container settings and vulnerable images, then fixing them and managing containers and compose projects from one small dashboard. |
| Trivy | The scanner Captain uses for image CVEs. Use it directly for CI pipelines and deeper scanning (secrets, IaC). |
| Docker Bench for Security | A full CIS Docker Benchmark audit of the host. Captain's checks are a smaller, practical subset. |
| Portainer | Full container platform: stacks, registries, users, teams, Kubernetes. |
| Dockge | A dedicated compose-stack manager (web terminal, several hosts through agents). Captain's Compose tab covers creating, editing, deploying and deleting stacks on one host. |
| Dozzle | Real-time log viewing. |

## Security score

**Security → Overview** rolls everything Captain knows into one score out of 100:

| Part | Points | What loses points |
|---|---|---|
| Container settings | 35 | Config findings: 6 points for a high one, 2 for a medium, ¼ for a low |
| Vulnerabilities | 35 | Fixable critical and high findings in the images in use, weighed by how reachable each image's containers are |
| Updates and coverage | 20 | Base systems at end of life, images with a newer build, images not scanned yet |
| Docker daemon | 10 | Daemon findings such as seccomp turned off |

Each part loses points more slowly as problems pile up, so one bad container can't zero a part and a long tail of low findings doesn't outweigh one critical. Accepted findings (see below) don't count, nor do findings with no fix yet, beyond a small amount for unfixed criticals. Grades: A from 90, B from 75, C from 60, D from 45, F below. The overview shows the change since a week ago, a 60-day trend (one point a day, recorded in the background and kept in `/data`), the **Fix first** list and every point lost by part. The grade is also shown in the navigation and in the dashboard header.

Reachability is read from the containers using an image: **network** (a port published on all interfaces), **host network**, **this host only** (ports bound to `127.0.0.1`) or internal. A critical finding in an image whose container is open to the network counts 2.5 times as much as the same finding in an image that only talks to other containers.

The score is a way to see progress and pick what to do next. It isn't an audit or a certification, and it only knows what Captain checks: a 100 doesn't mean nothing is wrong.

## Security checks

The **Security** section has two parts. They help you find and fix problems; they don't guarantee a setup is secure, and the config checks are a practical set rather than the full CIS Docker Benchmark.

**Config checks** read each container's settings (nothing is scanned or installed) and group findings by severity:

| Severity | Checks |
|---|---|
| High | privileged; host PID/IPC namespace; Docker socket mounted; writable mount of a system path (`/etc`, `/root`...); dangerous capabilities (`SYS_ADMIN`, `NET_ADMIN`...); a database port published on all interfaces |
| Medium | host network; seccomp/AppArmor disabled; any other port published on all interfaces |
| Low | runs as root; no memory limit; no healthcheck; image not pinned (`latest` or untagged) |

It also checks the Docker daemon (for example, whether seccomp is active). If a finding is intentional, mark it as accepted with a label. It stays visible but stops counting:

```yaml
services:
  traefik:
    labels:
      captain.security.ignore: "docker-sock,root-user"
```

Captain's own Docker socket mount is accepted automatically. Containers with a high or medium finding get a small badge on the main dashboard.

Press **Show fix** next to a container for the exact change: the lines to remove and add in that service's compose file (or the `docker run` flags for containers started by hand), with notes on when the setting is legitimately needed. Examples: binding a database port to `127.0.0.1`, a `mem_limit` sized from what the container uses now, a healthcheck for well-known images, or a read-only socket proxy instead of the Docker socket. Fixes that replace or edit lines mark the old ones and copy only the added lines, and a note warns when a key like `environment:` may already exist in your service. Copy the change and apply it with `docker compose up -d` or **Rebuild**, or press **Edit in compose** to have Captain make the change in the file for you to review and save (see [Compose projects](#compose-projects)). The **Changes** page lists the findings that appeared or disappeared since you last pressed **Mark as reviewed**.

**Vulnerabilities** scans the images used by running containers with Trivy; images used only by stopped containers aren't included in the list or score. Images that come into use unscanned are scanned automatically, **Scan all** skips images already scanned (use **Rescan** on one image to force it), and scans run two at a time once the database is ready. Open an image to see each CVE, its package, the fixed version and a link to details. Images are sorted **Fix first** by default: fixable critical and high findings first, weighed by how reachable the image's containers are (see [Security score](#security-score)); you can also sort by number of findings or by name.

Each finding is either a **system** package (installed by the base image's package manager: `apk`, `apt`, `dnf`...) or an **app** library (bundled inside a program: a Go binary, `node_modules`, a Python or Java app). The difference decides who can fix it:

- System packages can be fixed by a newer build of the image, by your own Dockerfile (`apk upgrade` / `apt-get upgrade`), or by **Patch** (below).
- App libraries live inside the program (`node_modules`, a Python environment, Composer vendor, Go binaries...), so only a new release of the program or a rebuilt image fixes them. **Fix packages** names the file each library was found in and, for pip, Composer, npm/yarn/pnpm and gem, a copyable command that upgrades it to the latest version; **Patch** builds those upgrades into `<tag>-patched` on top of any system patch, and the same commands are shown for manual/CI builds (see [Patching images](#patching-images)). Go libraries are compiled in, so the program has to be rebuilt.

Things to know:

- Mount a volume at `/data` (as in the examples above) so the vulnerability database, scan results, patch records and action history survive restarts. Without it everything still works, but Trivy's database is downloaded again after each restart and Captain's own state is not kept.
- The first scan downloads Trivy's database: about 80 MB to download, **about 1.6 GB on disk**. Nothing is downloaded until you scan.
- Trivy adds about 50 MB to the image download (about 170 MB on disk).
- Scans only read your images; they never change anything, so they still work in `READ_ONLY` mode.
- Behind a firewall or offline, point `TRIVY_DB_REPOSITORY` at a mirror. Set `SCAN_INTERVAL_HOURS` to rescan automatically.

Security has five tabs: **Overview** (the score), **Config checks**, **Vulnerabilities** (open an image for its findings, the packages that fix them and updates), **Updates** (every image's newer builds and versions, grouped; click one for what it fixes and the command to apply it) and **Changes** (what was fixed or is new since your last review, and each image's scan changes by day). To fix an image:

- **Check for updates** asks each image's registry whether its tag has a newer build, and lists newer patch, minor and major versions of the same tag line (`1.27-alpine` → `1.29-alpine`). Only public registry metadata is read, anonymously; nothing is pulled. Images that aren't in a public registry are marked *built here*.
- **Scan to compare** scans a newer build or version straight from its registry and says how many findings it fixes, how many remain and how many it brings. Newer software sometimes has new findings of its own, so compare before you switch.
- **Updates are advisory**: Captain no longer runs **Update all** or scheduled/automatic updates, and never changes compose image tags on its own. The Updates page shows newer builds, newer versions (including the `latest` tag) and what each would fix, with copyable compose lines and pull commands so your CI/CD pipeline or compose workflow can apply them. **Edit in <project>’s compose** opens the project's file with the new tag filled in, for you to review and save in the [compose editor](#compose-projects) (saving needs `COMPOSE_EDIT=true`). The Update tab also lists which bind mounts and volumes to back up first.
- Use **Patch** for images without a newer upstream image: it fixes system and app packages in a local `<tag>-patched` copy and can switch containers to it.
- **Activity** on the System page records updates, rebuilds, patches, applies, reverts, rollbacks, compose edits and cleanup with status, timing, errors and log links; chips filter it by kind or to the failed ones, and **Export JSON** / **Export CSV** download the full history. History is kept in `/data/captain.db` (legacy `/data/action-history.json` is imported automatically); retention is set with `ACTION_HISTORY_MAX` (default 200) and `ACTION_HISTORY_DAYS` (default 90). The section loads independently of the rest of the page, keeps the last list if a refresh fails, and polls while actions are running; repeatable actions with the same key are deduped while active.
- **Fix packages** lists each package with fixes and the lowest version that fixes it, system packages and app libraries apart, with the base system (flagged when it's end of life), even on images with more than 500 findings. If a newer upstream build or version exists, a banner points you to the Update tab first; if the scan is old or still running, it says so (and old scans offer a rescan). For images you build, it gives the upgrade line for your Dockerfile; for app libraries it gives per-package commands and a one-line terminal command that builds the `<tag>-patched` copy.
- **Patch** upgrades an image's outdated system packages with copa and stacks any app-library upgrades on top into the same `<tag>-patched` copy, for when the image's maintainer hasn't published a newer build yet, then offers to switch to it in one click. Images with only app-library fixes build an app-only patched copy without copa. The **Patch** page lists every image that can be patched: tick them (or tick all) and **Patch selected** queues them, one at a time. **Switch automatically** (on by default for both) retags each patched copy and recreates its containers as soon as the patch finishes; uncheck it to review the copy first. See [Patching images](#patching-images).
- After an update or switching to a patched copy, the new image is scanned automatically when it comes into use, and **Changes** shows what was fixed and what is new since the previous scan.

## Patching images

On the **Patch** page (or an image's **Fix packages** tab), **Patch** runs [copa](https://github.com/project-copacetic/copacetic) (bundled in the image) to upgrade its system packages, builds the app-library upgrades on top when there are any (or builds an app-only copy without copa), then scans the result and shows what it fixed and what remains:

- The result is one combined tag next to the original, `nginx:1.27-alpine` → `nginx:1.27-alpine-patched`, containing both system and app fixes. With **Switch automatically** ticked (the default), Captain also retags the copy and force-recreates its compose services when the patch finishes, just like **Switch to patched copy**; untick it to review the copy first. After a switch, Captain watches the recreated containers: if the recreate fails, or one of them exits, restarts or turns unhealthy before it has run for 20 seconds (or while its healthcheck is still starting after `DEPLOY_HEALTH_TIMEOUT_SEC`), the original image is put back and the services are recreated with it. A rolled-back or reverted copy is never switched in again automatically; the switch button still uses it if you choose to. npm upgrades skip devDependencies when the image was installed without them.
- The **Patch** page gathers it all in one place:
  - **Needs attention**: patched copies older than `PATCH_MAX_AGE_DAYS` or with a newer upstream build or version (with **Update**, **Re-patch** and **Revert**), containers still on the old layers (**Retry recreate**), failed patches and failed switches (**Patch again**, **Switch to it**, the log), and copies built but never switched to.
  - **Patchable**: every scanned image with fixable system or app packages, with how many each fixes. Images that have a newer upstream build or version are marked **Update available** and left out of **Select all**, since updating is the supported fix. **Patch selected** queues the ticked ones, one at a time; with **Switch automatically** ticked each is switched as its patch completes.
  - **In progress**, **Patched copies in use** (age, copa or app build, current or stale, **Re-patch** and **Revert**), **Can't patch** (with the reason) and the **History** of patches, switches and reverts.
  - Click an image for its patch drawer: the packages a patch upgrades, the **Patch** button and its options, the last result, how to use the copy and **Revert**.
- To use it, add the `docker-compose.override.yml` snippet Captain shows (pinning the service to the patched tag with `pull_policy: never`) and run `docker compose up -d`, or click **Switch to patched copy (retag + recreate)**: Captain retags the copy onto the tags the containers already use and force-recreates those compose services, so no compose file changes. The previous image for each tag is recorded in Captain's state database (`/data/captain.db`) and kept tagged as `<tag>-original` so it isn't a dangling image; its finding count is shown on the image page and cleanup hides those backups, and the patched copy itself, while the switch is active. A failed recreate puts the old tags back automatically, and **Revert to original image** restores the original and removes the backup tag (a later `docker compose pull` also brings upstream back).
- If a container can't be recreated (compose files not mounted, or a container started without compose), Captain retags the tag, lists the containers to recreate manually, and marks the patched image *recreate pending*. Vulnerability counts follow the patched copy and the original backup is excluded while the switch is active; recreate the listed containers to run the patched layers.
- Captain does not apply image updates itself; apply newer upstream images through CI/CD or compose, then patch again if needed. If a tag is pulled back to upstream outside Captain, the stale applied record is cleared and counts follow the image actually running; revert an app patch before replacing its image.
- The patched copy exists only on this host, so compose pulls skip it. Patch results survive restarts (an interrupted patch shows as failed), and the patched copy is scanned automatically.
- copa only upgrades system packages. For app libraries, **Patch** runs the same upgrade commands as `RUN` steps in a build on top of copa's output, labelled with the base image it was built from, so the combined `<tag>-patched` copy fixes both. **Fix packages** still lists one command per library for its package manager (pip, Composer, npm/yarn/pnpm, gem), plus a single terminal line (any terminal with Docker) that builds the same `<tag>-patched` copy manually; when Captain sees a new labelled `<tag>-patched` image it retags and recreates its compose services automatically, even without the page open (you can also switch with the override snippet or retag + recreate button). A **CI patch workflow** snippet is also available on the same page to turn the patch into a Dockerfile + GitHub Actions immutable image (recommended for production). Before offering an npm or Python fix, Captain checks that the fixed version runs on the image's runtime (its `engines.node` on the npm registry, its `requires_python` on PyPI) and marks it not fixable otherwise, saying which Node or Python it needs; images on Node older than 20 aren't app-patched at all. `@latest` can jump a major version and break the app, so test the rebuilt copy; Go binaries are compiled in and need the program rebuilt, and a newer upstream image is always the preferred fix when one exists.
- copa upgrades **every** outdated system package, not only the vulnerable ones, the way `apk upgrade` would.
- When the original tag gets a newer build, update to it and patch again if needed. Patched images show as *built here* in the update check.
- Supported base systems: Alpine, Debian, Ubuntu, RHEL, Rocky, Alma, CentOS, Amazon Linux, Oracle Linux, Azure Linux / CBL-Mariner, Photon and openSUSE / SLES. Distroless and `scratch` images can't be patched this way.
- If an image sets a custom `TMPDIR` path that only exists at runtime (for example LinuxServer Plex's `/run/plex-temp`), Captain temporarily creates that directory in a derived base image so package post-install scripts succeed during patching, then removes the temporary tag. Image-specific package script failures still show copa's error line; test any patched copy before switching it in.
- copa builds with BuildKit. It uses the one built into Docker, which needs Docker's [containerd image store](https://docs.docker.com/engine/storage/containerd/) (the default on new installs since Docker 29). On older setups, run a BuildKit container and set `COPA_BUILDKIT_ADDR` (for example `docker-container://buildkitd`). Captain says which applies when patching isn't available.
- Patching pulls the base system's packages from its usual mirrors. It's disabled in `READ_ONLY` mode, and copa adds about 30 MB to the image.

## Enabling Rebuild

The install script does this for you. Rebuild needs the compose files, which live on your host, not in Docker. Otherwise, mount the folders that hold your compose projects **read-only, at the same path as on the host**:

```yaml
services:
  captain:
    image: ghcr.io/aimansam/captain:latest
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /srv/stacks:/srv/stacks:ro        # same path inside and outside
```

Captain reads each project's location from its compose labels and shows a **Rebuild** button only when the files are reachable. Notes:

- It runs `docker compose -p <project> up -d --build` (for updates with pull, `pull --ignore-pull-failures` then `up -d` without `--build`, so services with both `image:` and `build:` like MISP use the pulled registry image instead of rebuilding source; images that exist only on this host are skipped), with Captain's own secrets kept out of the process environment. Switching to a patched copy and reverting only need the files readable: they retag the image and run compose `up -d --force-recreate` for the affected services, never writing your compose files.
- Captain can't rebuild its own project (it would stop itself). Run `docker compose up -d --build` on the host for that.
- Rebuild runs the build steps in your compose files, so only mount folders you trust. It's disabled in `READ_ONLY` mode.
- The image includes the Docker CLI, Compose and Buildx for this feature, which makes it larger than a bare Node image.

## Compose projects

The **Compose** tab lists every compose project on the host: the ones Captain finds from container labels (wherever their folder is) and the ones in its stacks folder (`COMPOSE_ROOT`), including projects never started. Each row shows whether it is running, its folder and files, and its last change, with **Edit** (or **View** when Captain can't edit it; the tooltip says why) and a **⋯** menu for **Start**, **Stop**, **Rebuild** or **Deploy** and **Delete**. A warning icon marks a project whose folder Captain can't reach, with the reason. **New project** opens in a drawer over the list. Below it, **Recent changes** lists the latest edits across projects.

Viewing needs only a read-only mount. Editing, creating and deleting are off until you turn them on:

```yaml
services:
  captain:
    environment:
      COMPOSE_EDIT: "true"
      COMPOSE_ROOT: /opt/stacks          # where new projects go
    volumes:
      - /srv/stacks:/srv/stacks          # writable now: no :ro
      - /opt/stacks:/opt/stacks          # the stacks folder, same path
```

The install script does all of this by default (`--no-compose-edit` mounts the folders read-only, `--compose-root none` drops the stacks folder). Then:

- **New project** asks for a name and a compose file (a small example or one of the starter templates) plus an optional `.env`, and creates `<COMPOSE_ROOT>/<name>/compose.yaml`. Nothing is written until `docker compose config` accepts it: the files go to a hidden folder first and are moved into place only when valid. **Create and deploy** runs `docker compose up -d` right away, with its output.
- **Editing**: a project's files open in the editor (the **Compose** link on a project card opens it too), with its `.env` in a tab of its own (offered as a new file when there is none). **Review changes** shows a line diff (before and after side by side on wide screens, or unified) and runs `docker compose config` on the new text (a `.env` is checked by passing it with `--env-file`; the file itself is never touched for this). Errors point at the line and **Go to line** jumps there. Saving refuses a file that changed on disk since you opened it, files over 256 KB, and files that are mounted read-only. **History** sits beside the editor and can be hidden for more room.
- **Every save is undoable.** Captain keeps the text from before each save (the last 20 per project, in `/data/captain.db`; not included in backups, since compose files and `.env` can hold passwords), and **History** lets you review and restore any of them. Creating, saving, restoring and deleting are listed under **System → Activity**.
- **Save and rebuild** saves, then rebuilds the project with the health gate on. If the rebuild or health check fails, or you press **Roll back** later, the previous file is put back too, unless you edited it again in the meantime.
- **Fixes come ready-made.** **Edit in compose** under **Show fix**, and **Edit in <project>’s compose** on the Update tab, open the editor with the change already applied for you to review. When a change can't be made safely (a key written on one line, an image set through a variable), Captain says why and which line to edit by hand.
- **Delete** is only offered for projects in the stacks folder. It shows what goes first: the containers (`docker compose down`), the folder with its size (including data kept in it, such as `./data` bind mounts) and, only if you tick it, the project's volumes. You type the project's name to confirm. If `down` fails, the folder is kept. Folders that are links to somewhere else, and Captain's own project, are refused.
- **Where the files are**: a project whose compose files Captain can't read says why, in its row: **On the host, not mounted in Captain** (the files are there, Captain just doesn't see that folder: **How to mount** shows the line to add, or for `install.sh` installs, how to have it found), or **Compose files gone: moved or deleted**. Captain sees only the folders mounted into it, so to tell the two apart it asks Docker: it creates a container from its own image that mounts the file read-only, which Docker refuses for a path that doesn't exist on the host, and removes it at once without starting it. Results are kept for 5 minutes.
- **Adopt into Compose**: a project whose compose files are gone (moved or deleted on the host, so Captain can't rebuild, patch or recreate it) gets an **Adopt** button. A project whose files are still on the host isn't offered for adopting: mount its folder instead. Captain reads its containers and writes a `compose.yaml` from what they run: the image, command, environment, ports, volumes, networks, restart policy, limits, healthcheck and labels, leaving out what the image already sets. Volumes and networks keep their names, so the data stays, and the environment values go in a private `.env` (readable only by its owner) instead of the compose file. Notes point out what needs a look, such as an image built from source that isn't there any more (kept with `pull_policy: never`). You review and can edit both files; nothing is written until `docker compose config` accepts them. **Adopt** puts them in `<COMPOSE_ROOT>/<project>`; **Adopt and deploy** then runs `docker compose up -d`, which takes over the containers under the same project name and recreates any whose settings differ (a short restart). From then on it's a project like any other. Captain's own project can't be adopted.
- If the folder is a git repository, Captain says so: commit the change there too.
- Files are rewritten in place, so their owner and permissions stay the same. Line endings are kept.
- Only admins can open the Compose tab or view and edit compose files (session login, admin token or SSO admin role); they can hold passwords. Everything that writes is refused in `READ_ONLY` mode, and Captain can't rebuild or delete its own project.

## Updating Captain

Captain asks GitHub about twice a day whether a new release is out (`UPDATE_CHECK=false` turns that off; **Check now** still works), and Docker whether the registry has a newer build of the tag Captain runs, which the daily rebuild produces with fresh security fixes. When a new version is out, the System icon gets a **new** badge, the System page's **Updates** panel says so, and a `captain_update` event goes to `NOTIFY_WEBHOOK_URL` once per version.

**Update to X** (admins only, refused in read-only mode) shows what will happen and then:

1. starts a short-lived helper container, `captain-self-update`, from Captain's current image, with the Docker socket and Captain's compose folder (read-only) mounted and no network of its own;
2. the helper runs `docker compose pull` and `docker compose up -d` for Captain's own service, found from the compose labels on Captain's container, so the new container keeps the same settings, ports and data volume;
3. it waits up to 90 seconds for the new container to be healthy. If it doesn't start or doesn't become healthy, the helper puts the previous image back and starts it again;
4. the page shows the helper's progress, waits while Captain restarts and reloads on the new version. The new Captain records the result in **Activity**, sends `captain_updated` or `captain_update_failed` to the webhook and removes the helper.

What Update does depends on the image tag Captain runs:

| Tag | What Update does |
| --- | --- |
| `latest` (the install script's default) | Pulls the new release. |
| `0.8` | Pulls the newest `0.8.x`; for `0.9.0` it first shows the one-line change to the tag, as below. |
| `0.8.3` | Shows the one-line change to `0.8.4` in your compose file, or to `CAPTAIN_VERSION` in its `.env` (where the install script puts the tag). Nothing is written until you confirm. A copy of the file is kept next to it, and put back if the new version fails. |
| a digest, or a tag that isn't a version | Shows the commands to run yourself. |

Captain started with `docker run` instead of compose can't recreate itself with the same options, so the panel shows the `docker pull` command and what to re-create instead.

**Update automatically** (off by default) runs the update once a day at the hour you pick, in the server's time zone, which the panel shows. It only installs updates that need no file change: a pinned version is announced, not changed. Each automatic update is recorded in Activity like a manual one.

## Settings

The **Settings** page (the gear icon, admins only) has five tabs:

| Tab | What's on it |
|---|---|
| **General** | Scans, Trivy database mirrors, release checks, how long Activity is kept, and **Run setup again** |
| **Patching** | The health check after updates, rebuilds and patch switches, when patched copies need attention, the free disk patching needs, BuildKit |
| **Access** | The sign-in password, the HTTPS cookie, the reverse proxy, the API tokens |
| **Notifications** | The notification webhook and the CI webhook token |
| **Container** | Captain's own port, address, mounted project folders and stacks folder, and the settings only changed on the host |

Unsaved changes are kept when you switch tabs: a dot marks each tab that has some, and **Save** saves them all.

**Settings Captain uses straight away**, on the first four tabs, need no restart. **Generate** makes an API or CI token in the browser. A value saved here replaces the one in `.env` (its badge says **set here**); **use .env** goes back to the `.env` value. Saved values live in Captain's data volume, not in backups. Secrets (tokens, the webhook address) are never shown again, only whether they are set. `READ_ONLY`, `POLICY_REQUIRE_HEALTH_CHECK` and the single sign-on settings are listed but changed only on the host, since turning them off from the page would undo their point. The HTTPS cookie can only be turned on from a page opened over HTTPS, so you can still sign in.

**Sign-in password**: change it with the current one. It's stored hashed (scrypt) in Captain's data and replaces `ADMIN_PASSWORD`; every other browser is signed out. If you forget it, reset it; after a restart Captain signs in with `ADMIN_PASSWORD` again if one is set, or prints a new setup code:

```bash
docker exec captain node src/reset-password.js
docker restart captain   # then enter the new setup code from: docker logs captain
```

**Captain's container**: the port, the address it listens on (every address, only this host, or one address), which compose project folders are mounted (every project found, chosen ones, or none), the stacks folder and whether compose files can be edited. These are fixed when Captain's container is made, so they work only for an install made by `install.sh`, whose files Captain can rewrite the same way. **Review change** shows the `.env` lines and the compose file diff; **Apply** writes both (keeping a copy of each next to them) and recreates Captain through the same helper container as [updates](#updating-captain), which puts both copies back if Captain doesn't come up healthy within 90 seconds. After a new port or address, open Captain at the new address and press **Keep** within 3 minutes; otherwise it goes back to the previous settings by itself. Running `install.sh` again later keeps what you set here.

**First setup**: a new install asks for the setup code from its log and a password, then opens a guided setup: your own password, which projects Captain sees, scans and Captain updates, the reverse proxy and how Captain is reached, then a summary. **Skip setup** closes it for good, and **Run setup again** opens it again. `install.sh` stays the way to get Captain running; the setup takes over from there.

## Configuration

None of these are required: Captain runs with none of them set. They go in Captain's `.env` (or the compose file); most can also be changed later on the [Settings](#settings) page.

| Variable | Default | Description |
|---|---|---|
| `ADMIN_PASSWORD` | none | Login password, at least 8 characters. Without it, Captain prints a one-time setup code in its log and you pick the password on the first visit. A password changed on the Settings page replaces it. |
| `SESSION_SECRET` | generated | Key that signs sessions. Captain makes one on its first start and keeps it in `/data`, so sessions survive restarts. Set it (`openssl rand -hex 32`) only to choose your own. |
| `PORT` | `8787` | Port inside the container. |
| `SECURE_COOKIE` | `false` | Set `true` when served over HTTPS. |
| `TRUST_PROXY` | `false` | Set when Captain is behind a reverse proxy, so login rate limiting sees each client's address: `1` (one proxy in front), `loopback`, or the proxy's address or subnet. Leave it unset if Captain is reached directly, or the client address could be faked. |
| `READ_ONLY` | `false` | View-only mode: every action and cleanup is disabled. |
| `COMPOSE_EDIT` | `false` | Let admins edit, create and delete compose projects in Captain. The project folders must be mounted without `:ro`. See [Compose projects](#compose-projects). |
| `COMPOSE_ROOT` | none | Stacks folder for projects created in the Compose tab, e.g. `/opt/stacks`. Mount it at the same path, writable. |
| `SCAN_INTERVAL_HOURS` | `0` | Rescan images automatically every N hours (`0` = only when you press Scan). |
| `UPDATE_CHECK` | `true` | Ask GitHub about twice a day whether a new Captain release is out, and the registry whether Captain's tag has a newer build. `false` asks only when you press **Check now**. See [Updating Captain](#updating-captain). |
| `TRIVY_DB_REPOSITORY` | Trivy default | Mirror for the vulnerability database, e.g. `public.ecr.aws/aquasecurity/trivy-db`. |
| `COPA_BUILDKIT_ADDR` | Docker's BuildKit | BuildKit address for **Patch**, for Docker setups without the containerd image store, e.g. `docker-container://buildkitd` or `tcp://buildkitd:1234`. |
| `DEMO` | `false` | Serve fake data instead of talking to Docker. |

## Securing Captain itself

Captain mounts the Docker socket. **Anyone who can sign in can control every container on the host**, which is effectively root. Please:

- Use a long, unique password. Failed logins are rate limited (5 per 15 minutes per address), and a setup code is replaced after 5 wrong tries. Changing the password (on the Settings page, or `ADMIN_PASSWORD`) signs out every session.
- Don't expose it directly to the internet. Keep it on your LAN, behind a VPN, or behind a reverse proxy or tunnel with its own authentication, and set `SECURE_COOKIE=true` when using HTTPS. Behind a proxy, also set `TRUST_PROXY` so one person's failed logins don't lock everyone out.
- Use `READ_ONLY=true` if you only want to look.

Actions are only accepted from Captain's own page: other sites, and other apps on the same host, can't trigger them through your browser, and Captain can't be embedded in another page. Captain has no endpoint for running arbitrary commands or creating containers (the only containers it makes on its own are the update helper and, to see whether a project's compose files are still on the host, a never-started container from its own image with that file mounted read-only, removed at once), and it writes compose files only when `COMPOSE_EDIT=true` and an admin saves a reviewed change (and its own compose file and `.env` only when an admin applies reviewed container settings), and creates or deletes project folders only inside `COMPOSE_ROOT`. What it runs is `docker compose up` for a project's own compose files when you press Rebuild, Trivy to read your images when you press Scan, copa to write a patched copy of an image when you press Patch or Patch selected, and `docker compose up -d --force-recreate` for the services using an image when you switch to a patched copy or revert. Switching retags the patched copy onto the tags those containers already use; the previous image per tag is recorded in `/data/captain.db` and kept under a `<tag>-original` backup tag (alongside patch records and scan results in the same database) so it can be restored. It contacts image registries for your images only when you press **Check for updates** or **Scan to compare**. For itself, it asks GitHub's API about twice a day for the newest Captain release and Docker for the newest build of its own tag (`UPDATE_CHECK=false` stops both until you press **Check now**), and an update starts the `captain-self-update` helper container described in [Updating Captain](#updating-captain). See [SECURITY.md](SECURITY.md) to report a vulnerability.

Captain's own image is scanned the same way: CI scans every build with the bundled Trivy and fails on fixable high or critical findings in its Alpine or Node packages. The bundled Trivy and copa are compiled from their release source with the newest Go patch release and `golang.org/x` libraries, and the latest release is rebuilt every day with fresh base packages under the same tags. The **Updates** panel on the System page offers those builds too, or run `docker compose pull && docker compose up -d`.

## Troubleshooting

Common patch/update issues (disk space, unreachable compose files, skipped updates, app-patch switching, old job logs and restarting containers) are covered in [docs/troubleshooting.md](docs/troubleshooting.md). The image page's **Debug details** and `[patch]` server log lines contain the same diagnostics. For the CI side (GitHub Actions build/test/scan/SBOM/sign template and deploy-by-digest flow), see [docs/ci-cd.md](docs/ci-cd.md) and [docs/ci-template.yml](docs/ci-template.yml). State backup/restore (also on the System page) and migration are documented in [docs/backup.md](docs/backup.md). API automation can authenticate with `Authorization: Bearer <token>` using `CAPTAIN_VIEWER_TOKEN` (read-only), `CAPTAIN_OPERATOR_TOKEN` (actions, no restore) or `CAPTAIN_ADMIN_TOKEN` (all); the session login remains admin. SSO via an OIDC proxy (Authelia/oauth2-proxy) is supported by setting `CAPTAIN_SSO_HEADER` (e.g. `X-Forwarded-User`), `CAPTAIN_SSO_TRUST_PROXY=true`, `TRUST_PROXY`, and `CAPTAIN_SSO_ROLE` (`viewer`/`operator`/`admin`); the trusted proxy must strip client-supplied headers.

## Development

```bash
# backend
cd server && npm install && DEMO=true ADMIN_PASSWORD=demo npm start     # http://localhost:8787
# frontend (hot reload, proxies /api to :8787)
cd web && npm install && npm run dev
# checks (same as CI)
cd server && npm test && npm run lint
cd web && npm test && npm run lint && npm run build
```

Regenerate the screenshots and demo GIF with `scripts/screenshots.py` (see the file header).

The code is organized as a modular monolith: the server is split by domain under `server/src/` (`core/`, `containers/`, `deploy/`, `security/`, `patching/`, `catalog/`, `http/`) and the web app by feature under `web/src/components/` (`layout/`, `containers/`, `compose/`, `security/`, `patch/`, `system/`, `deploy/`, `cleanup/`). See [docs/architecture.md](docs/architecture.md) for the layout and conventions.

## Roadmap

- Crash and unexpected-stop alerts with an event timeline
- Locked containers that refuse stop, restart and cleanup
- CPU and memory history charts
- Healthcheck and restart-loop indicators
- Wider coverage of the CIS Docker Benchmark

Ideas and pull requests are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). The bundled Inter font is under the [SIL Open Font License 1.1](web/src/assets/fonts/Inter-LICENSE.txt).
