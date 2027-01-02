# Security

The **Security** section has five tabs: **Overview** (the score), **Vulnerabilities** (open an image for its findings, the packages that fix them and updates), **Updates** (every image's newer builds and versions, grouped; click one for what it fixes and the command to apply it), **Config checks** and **Changes** (what was fixed or is new since your last review, and each image's scan changes by day).

It helps you find and fix problems; it doesn't guarantee a setup is secure, and the config checks are a practical set rather than the full CIS Docker Benchmark.

- [Security score](#security-score)
- [Config checks](#config-checks)
- [Vulnerabilities](#vulnerabilities)
- [Fixing an image](#fixing-an-image)
- [Captain's own security](#captains-own-security)

![Security score](security-score.png)

## Security score

**Security → Overview** rolls everything Captain knows into one score out of 100. It starts at 100, and every problem takes a percentage of what is left: one that takes 20% and one that takes 10% leave 100 → 80 → 72. So a single serious problem shows however clean the rest is, nothing is hidden by a limit for its kind, and fixing something always gives something back.

How much a problem takes:

| Problem | Takes |
|---|---|
| A high config finding | 15%, or 20% on a container reachable from the network |
| A medium config finding | 3%, or 4% when reachable |
| Low config findings | At most 10% for all of them together |
| Vulnerabilities in an image | Up to 50% for one reachable from the network, 35% from this host only, 25% from other containers only. One critical with a fix takes 25%, 13% and 6%; those without a fix take much less |
| A base system at end of life | 5%, or 11% when reachable |
| Images not scanned | 40% when none are, less by the share that is: 1 of 10 takes 4% |
| A newer build waiting | 1% |
| Docker's API open without encryption | 60%; other daemon findings 10% |

More of the same problem takes more, but each one less than the one before: of one kind of finding, or of images with vulnerabilities, the worst counts in full, the second for 1/√2, the third for 1/√3 and so on. An image with a critical vulnerability that can be reached from the network takes at least 11%, with a fix or without, so there is no A while there is one. Accepted findings (see below) and stopped containers cost nothing. Healthy containers don't make up for a bad one.

Grades: A from 90, B from 75, C from 60, D from 45, F below. The percentages next to the items multiply out to the part's, and the parts to the score. While an image is scanned again its last finished scan counts, and **Not in the score yet** says how many images were last scanned more than a week ago. When an update of Captain changes how the score is worked out, earlier days are drawn faintly and not compared with. The overview shows the change since a week ago, a 60-day trend (one point a day, recorded in the background and kept in `/data`), everything that lowers the score by part, the **Fix first** list, and what Captain hasn't scanned or checked yet and so can't count. The grade is also shown in the navigation and in the dashboard header.

Reachability is read from the containers using an image: **network** (a port published on all interfaces), **host network**, **this host only** (ports bound to `127.0.0.1`) or internal.

The score is a way to see progress and pick what to do next. It isn't an audit or a certification, and it only knows what Captain checks: a 100 doesn't mean nothing is wrong.

## Config checks

**Config checks** read each container's settings (nothing is scanned or installed) and group findings by severity, with those you accepted in a group of their own:

| Severity | Checks |
|---|---|
| High | privileged; host PID/IPC namespace; control of Docker through a mount (the socket, or a folder that holds it such as `/run` or `/`, read-only or not); writable mount of a system path (`/`, `/etc`, `/etc/cron.d`, `/root/.ssh`, `/var/lib/docker`...); raw disk or memory devices; dangerous capabilities (`SYS_ADMIN`, `NET_ADMIN`, `SYS_RAWIO`...); a database port or the Docker API (2375) published on all interfaces |
| Medium | host network; seccomp, AppArmor or the protected system paths unconfined; a database set to allow no password; any other port published on all interfaces, `docker run -P` included |
| Low | runs as root; no memory limit; no healthcheck; image not pinned (`latest` or untagged) |

Findings on **stopped containers** are listed in their own section below and don't count in the score or the totals until the container runs.

It also checks the Docker daemon (its settings are in a line at the bottom): whether seccomp is active, and whether Docker's API listens on a network address without encryption or without checking who connects.

A folder that holds the Docker socket is flagged only when the container's user could open the socket: one running as root, or with extra groups. A monitoring agent that reads `/` as `nobody` isn't flagged. An app's own folder below a system one, such as `/etc/nginx`, isn't either.

If a finding is intentional, mark it as accepted with a label. It stays visible but stops counting:

```yaml
services:
  traefik:
    labels:
      captain.security.ignore: "docker-sock,root-user,port-all-interfaces:80"
```

For ports, paths, devices and capabilities, name what you accept: `port-all-interfaces:80` accepts port 80, and a port opened later shows up as a new finding. The check's name alone (`port-all-interfaces`) accepts everything it finds on that container, now and later. **Or accept the risk** in a finding's fix writes the entry for you. The number is the port inside the container.

The label counts only on the container (`labels:` in the compose file, or `docker run --label`). One that comes with the image is ignored, so an image can't accept its own risks.

Captain's own Docker socket mount is accepted automatically. Containers with a high or medium finding get a small badge on the main dashboard.

Open a check and press **Fix** next to a container for the exact change: the lines to remove and add in that service's compose file (or the `docker run` flags for containers started by hand), with notes on when the setting is legitimately needed. Examples: binding a database port to `127.0.0.1`, a `mem_limit` sized from what the container uses now, a healthcheck for well-known images, or a read-only socket proxy instead of the Docker socket. Fixes that replace or edit lines mark the old ones and copy only the added lines, and a note warns when a key like `environment:` may already exist in your service. Copy the change and apply it with `docker compose up -d` or **Rebuild**, or press **Edit in compose** to have Captain make the change in the file for you to review and save (see [Compose projects](compose.md)). The **Changes** tab lists the findings that appeared or disappeared since you last pressed **Mark as reviewed**, one more open port on the same container included.

With a [notification webhook](settings.md#webhooks) set, Captain also reports new high findings on running containers within about five minutes, each one once.

![Config check fix](security.png)

## Vulnerabilities

**Vulnerabilities** scans the images used by running containers with [Trivy](https://github.com/aquasecurity/trivy); images used only by stopped containers aren't included in the list or score. Images that come into use unscanned are scanned automatically, **Scan all** skips images scanned in the last day (use **Rescan** on one image to force it), and scans run two at a time once the database is ready. Open an image to see each CVE, its package, the fixed version and a link to details. Images are sorted **Fix first** by default: fixable critical and high findings first, weighed by how reachable the image's containers are (see [Security score](#security-score)); you can also sort by number of findings or by name.

Each finding is either a **system** package (installed by the base image's package manager: `apk`, `apt`, `dnf`...) or an **app** library (bundled inside a program: a Go binary, `node_modules`, a Python or Java app). The difference decides who can fix it:

- System packages can be fixed by a newer build of the image, by your own Dockerfile (`apk upgrade` / `apt-get upgrade`), or by [Patch](patching.md).
- App libraries live inside the program (`node_modules`, a Python environment, Composer vendor, Go binaries...), so only a new release of the program or a rebuilt image fixes them. **Fix packages** names the file each library was found in and, for pip, Composer, npm/yarn/pnpm and gem, a copyable command that upgrades it to the latest version; **Patch** builds those upgrades into `<tag>-patched` on top of any system patch, and the same commands are shown for manual or CI builds. Go libraries are compiled in, so the program has to be rebuilt.

Things to know:

- The first scan downloads Trivy's database: about 80 MB to download, **about 1.6 GB on disk**. It starts by itself, a couple of minutes after Captain does or when you first open a page. Keep it in a volume at `/data` so it survives restarts.
- Trivy adds about 50 MB to the image download (about 170 MB on disk).
- Scans only read your images; they never change anything, so they still work in `READ_ONLY` mode.
- Behind a firewall or offline, point `TRIVY_DB_REPOSITORY` at a mirror. It's on the Settings page's **General** tab.

### Scheduled scans

Captain scans each image again once its last scan is a day old, because new vulnerabilities are published every day. Change the hours, or set 0 to turn it off, in **Settings → General** (**Scan every image again every**, `SCAN_INTERVAL_HOURS`).

Installs from before 0.19 have the old default, 0, written in their `docker-compose.yml`, and Captain can't tell that from a 0 you chose, so the schedule stays off there. To turn it on, save 24 on the Settings page. With an `install.sh` install, running `install.sh` again does it too.

![Vulnerabilities](vulnerabilities.png)

## Fixing an image

- Captain checks every image once a day (`IMAGE_UPDATE_CHECK_HOURS`, `0` turns it off). **Check for updates** does it now: it asks each image's registry whether its tag has a newer build, and lists newer patch, minor and major versions of the same tag line (`1.27-alpine` → `1.29-alpine`). Only public registry metadata is read, anonymously; nothing is pulled. Images that aren't in a public registry are marked *built here*.
- **Scan to compare** scans a newer build or version straight from its registry and says how many findings it fixes, how many remain and how many it brings. Newer software sometimes has new findings of its own, so compare before you switch.
- **Updates are advisory**: Captain never runs updates of your images on a schedule, and never changes compose image tags on its own. The Updates tab shows newer builds, newer versions (including the `latest` tag) and what each would fix, with copyable compose lines and pull commands so your CI/CD pipeline or compose workflow can apply them. **Edit in <project>’s compose** opens the project's file with the new tag filled in, for you to review and save in the [compose editor](compose.md) (saving needs `COMPOSE_EDIT=true`). The Update tab also lists which bind mounts and volumes to back up first. Captain itself is different: it [updates itself](install.md#updating-captain) from the System page.
- **Fix packages** lists each package with fixes and the lowest version that fixes it, system packages and app libraries apart, with the base system (flagged when it's end of life), even on images with more than 500 findings. If a newer upstream build or version exists, a note points you to the Update tab first; if the scan is old or still running, it says so (and old scans offer a rescan). For images you build, it gives the upgrade line for your Dockerfile; for app libraries it gives per-package commands and a one-line terminal command that builds the `<tag>-patched` copy.
- **Patch** fixes system and app packages in a local `<tag>-patched` copy, for when the image's maintainer hasn't published a newer build yet, and can switch containers to it. See [Patching images](patching.md).
- After an update or switching to a patched copy, the new image is scanned automatically when it comes into use, and **Changes** shows what was fixed and what is new since the previous scan.
- **Activity** on the System page records updates, rebuilds, patches, applies, reverts, rollbacks, compose edits and cleanup with status, timing, errors and log links; chips filter it by kind or to the failed ones, and **Export JSON** / **Export CSV** download the full history. History is kept in `/data/captain.db`; retention is set with `ACTION_HISTORY_MAX` (default 200) and `ACTION_HISTORY_DAYS` (default 90).

## Captain's own security

Captain mounts the Docker socket, so an admin or operator who signs in can control every container on the host. Give everyone [an account of their own](settings.md#users-and-roles) with only the role they need; the server checks the role on every request, and Activity records who did what. The [README](https://github.com/aimansam/captain#keep-it-safe) lists how to keep it safe; this is what Captain does and doesn't do with that access.

With [HTTPS](install.md#https) (the `install.sh` default), the password and the session cookie are only sent encrypted; the cookie is then marked Secure, and plain http from other machines is redirected. Captain's own certificate authority is limited by name constraints to private addresses and local names, so a device that trusts it can't be shown a fake certificate for an internet site, even by someone who steals its key from `/data/tls`.

Failed sign-ins are rate limited (5 per 15 minutes per address; signing in clears only the failed ones for that username), as are wrong API and webhook tokens (10 different ones), a setup code is replaced after 5 wrong tries, and a new password signs that user out everywhere else, and signing out ends the session on the server too. There is no built-in or default password: the first admin is made with the setup code.

Actions are only accepted from Captain's own page: other sites, and other apps on the same host, can't trigger them through your browser, and Captain can't be embedded in another page. Its pages run scripts and styles from Captain itself only. Captain has no endpoint for running arbitrary commands or creating containers (the only containers it makes on its own are the update helper and, to see whether a project's compose files are still on the host, a never-started container from its own image with that file mounted read-only, removed at once), and it writes compose files only when `COMPOSE_EDIT=true` and an admin saves a reviewed change (and its own compose file and `.env` only when an admin applies reviewed container settings), and creates or deletes project folders only inside `COMPOSE_ROOT`. What it runs is `docker compose up` for a project's own compose files when you press Rebuild, Trivy to read your images when you press Scan, copa to write a patched copy of an image when you press Patch or Patch selected, and `docker compose up -d --force-recreate` for the services using an image when you switch to a patched copy or revert. Switching retags the patched copy onto the tags those containers already use; the previous image per tag is recorded in `/data/captain.db` and kept under a `<tag>-original` backup tag so it can be restored. It contacts image registries for your images only when you press **Check for updates** or **Scan to compare**. For itself, it asks GitHub's API about twice a day for the newest Captain release and Docker for the newest build of its own tag (`UPDATE_CHECK=false` stops both until you press **Check now**), and an update starts the `captain-self-update` helper container described in [Updating Captain](install.md#updating-captain). See [SECURITY.md](https://github.com/aimansam/captain/blob/main/SECURITY.md) to report a vulnerability.

Captain's own image is scanned the same way: CI scans every build with the bundled Trivy and fails on fixable high or critical findings in its Alpine or Node packages. The bundled Trivy and copa are compiled from their release source with the newest Go patch release and `golang.org/x` libraries, and the latest release is rebuilt every day with fresh base packages under the same tags, which **Update** on the System page offers too.
