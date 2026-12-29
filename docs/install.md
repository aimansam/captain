# Install, update and uninstall

- [Install with the script](#install-with-the-script)
- [HTTPS](#https)
- [Which folders Captain mounts](#which-folders-captain-mounts)
- [Install without the script](#install-without-the-script)
- [Mounting project folders by hand](#mounting-project-folders-by-hand)
- [Moving a hand-made install to install.sh](#moving-a-hand-made-install-to-installsh)
- [Updating Captain](#updating-captain)
- [Uninstall](#uninstall)

## Install with the script

Run this on the Linux machine whose containers you want to watch (needs Docker and Compose v2):

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh
```

What it does:

- Writes `docker-compose.yml` and a short `.env` to `/opt/captain` (`~/captain` when not root). The `.env` holds only Captain's container settings: port, address, mounted folders. Everything else is set on Captain's [Settings](settings.md) page.
- Finds your compose projects and mounts their folders (see [below](#which-folders-captain-mounts)), and creates a stacks folder for new projects (`/opt/stacks`, `~/stacks` when not root), so Rebuild and the [Compose tab](compose.md) work straight away.
- Turns on [HTTPS](#https) with Captain's own certificate, made for this host's LAN address and name.
- Starts Captain and prints its address (`https://192.168.1.10:8787`), the certificate's fingerprint and a one-time **setup code**. Open the address, enter the code and make your account: a username and a password.

If your user can't use Docker, pipe it to `sudo sh` instead. Running the script again upgrades Captain and keeps your settings; run it again after adding a compose project, to mount its folder too.

Options go after `sh -s --`:

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh -s -- --port 9000 --bind 127.0.0.1
```

| Option | What it does |
| --- | --- |
| `--dir DIR` | Where to keep the compose file and `.env` |
| `--port PORT` | Port to serve on (default `8787`) |
| `--bind ADDRESS` | Only listen on this address, e.g. `127.0.0.1` (default: all; `--bind all` resets it) |
| `--version TAG` | Run a specific release, e.g. `0.2.0` (default `latest`) |
| `--read-only` | View-only dashboard |
| `--stacks DIR` | Mount only this folder of compose projects instead of finding them; repeatable. `--stacks auto` goes back to finding them, `--stacks none` mounts none |
| `--compose-root DIR` | Folder for projects created in the Compose tab (default `/opt/stacks`, `~/stacks` when not root); `--compose-root none` turns it off |
| `--no-compose-edit` | Mount the project folders read-only: view and Rebuild, but no editing in Captain (`--compose-edit` turns it back on) |
| `--no-https` | Serve plain http (`--https` turns HTTPS on, also for an install from before 0.15.0) |
| `--https-host NAME` | Also make the certificate for this name or address, e.g. `captain.home.arpa`; repeatable, `--https-host none` clears them |

Prefer to read a script before running it? Download it first (`curl -fsSLO …/install.sh`), then run `sh install.sh --help`.

The setup code works once, and only someone who can read Captain's log has it. After 5 wrong tries Captain replaces it and prints the new one in its log (`docker logs captain`), so it can't be guessed. That way nobody who reaches the page first can take it over. A short guided setup follows the first sign-in.

## HTTPS

A new install serves HTTPS on its port, so the password and your session never cross the network in the clear. Plain `http://` from another machine is sent on to `https://`; Captain's own health check and `install.sh` still use plain http from inside the container.

There's no certificate to buy or renew: Captain makes its own small certificate authority in its data volume, and with it a certificate for `localhost`, this host's LAN address and its name, which `install.sh` finds again on every run. The certificate is renewed by itself a month before it runs out, and made again when the names change.

**The first visit** shows a browser warning, since the browser doesn't know Captain's authority yet. Either accept it once, after checking that the fingerprint matches the one `install.sh` printed, or trust Captain's authority on the device so there's no warning at all: **Settings → Access → Download Captain's certificate**, with the steps for Windows, macOS, Linux, iPhone and Android beside it. That authority can only vouch for private addresses (`10.x`, `172.16–31.x`, `192.168.x`, `100.64.x`–`100.127.x`, IPv6 ULA) and local names (`localhost`, `.local`, `.lan`, `.home`, `.internal`, `.home.arpa`, and the names you gave it), so trusting it can't be used to fake any site on the internet. Its key never leaves Captain's data volume.

The fingerprint is in Captain's log too:

```bash
docker logs captain 2>&1 | grep 'HTTPS certificate'
```

- **Another name**: reach Captain by a DNS name of your own? Add it with `--https-host captain.home.arpa`. Turning HTTPS on from the Settings page's Container tab adds the address the page is open at.
- **Your own certificate**: put `HTTPS_CERT_FILE` and `HTTPS_KEY_FILE` (PEM files inside the container; mount them read-only) in `.env` and run `install.sh` again. Captain uses them instead of its own and reads them again twice a day, so a renewed certificate is picked up.
- **Behind a reverse proxy**: a proxy that already serves HTTPS can keep doing so. Point it at `https://` with certificate checks off (or trusting Captain's authority), or turn Captain's HTTPS off with `--no-https`. A proxy that talks plain http to Captain gets a redirect.
- **Off**: `--no-https`, or the switch on **Settings → Container**. Installs from before 0.15.0, and `docker run` without `HTTPS=true`, stay on http until you turn it on.

## Which folders Captain mounts

Rebuild, patch switches and the compose editor need each project's compose files, which live on the host, not in Docker. Captain sees only the folders mounted into it, at the same path as on the host.

By default (`--stacks auto`) the script mounts, on every run:

- the folder of each compose project on the host, read from its containers' labels;
- the folders those projects build from, when they're outside the project's folder (a compose file in `deploy/` that builds from `..`), found with `docker compose config`;
- the stacks folder.

A folder inside another one on the list is covered by it, and Captain's own folder is left out: its container settings are changed on the [Settings](settings.md#captains-container) page instead. Folders are mounted writable, so the compose editor can save, unless you pass `--no-compose-edit`. Paths with `,` `:` `"` `\` or `$` are skipped, since they would break the compose file.

The Settings page's **Container** tab can change the same list later, with **Every project found**, **Only these** or **None**.

## Install without the script

With plain Docker:

```bash
docker run -d --name captain --restart unless-stopped \
  -p 8787:8787 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v captain-data:/data \
  ghcr.io/aimansam/captain:latest
```

Or with Docker Compose:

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
      - captain-data:/data          # vulnerability database and scan results

volumes:
  captain-data:
```

No `.env` is needed. On its first start Captain prints a one-time setup code in its log:

```bash
docker logs captain    # Setup code: ABCD-EFGH-JKMN  (open Captain and enter it to make your account)
```

Open <http://localhost:8787>, enter the code and make your account. Works on amd64 and arm64 (Raspberry Pi included).

Mount a volume at `/data`, as above, so the vulnerability database, scan results, patch records and action history survive restarts. Without it everything still works, but Trivy's database is downloaded again after each restart and Captain's own state is not kept.

Without the script, mount your project folders yourself (next section). The Settings page can change Captain's own container settings only for an install made by the script.

## Mounting project folders by hand

Mount each folder that holds compose projects **at the same path as on the host**:

```yaml
services:
  captain:
    image: ghcr.io/aimansam/captain:latest
    environment:
      COMPOSE_EDIT: "true"                # let admins edit compose files in Captain
      COMPOSE_ROOT: /opt/stacks           # where new projects go
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - captain-data:/data
      - /srv/stacks:/srv/stacks           # same path inside and outside
      - /opt/stacks:/opt/stacks           # the stacks folder
```

- Add `:ro` to a folder to only view and rebuild its projects; editing, creating and deleting need it writable and `COMPOSE_EDIT=true`.
- A project that builds from outside its folder (`context: ..`) needs that folder mounted too, or one above it.
- Captain reads each project's location from its compose labels and shows **Rebuild** only when the files are reachable. A project whose folder isn't mounted says so on the Compose tab, and **How to mount** shows the line to add.
- Rebuild runs the build steps in your compose files, so only mount folders you trust.

## Moving a hand-made install to install.sh

If you run Captain from a compose file you wrote, moving to the script gives you the folder finding and the Settings page's **Container** tab. Captain's data lives in its `/data` volume, which the script names `captain_captain-data`; copy yours into it so patch records, scan results and history come along:

```bash
# in the folder of your current Captain
docker compose down                                   # keeps the volume
docker volume create --label com.docker.compose.project=captain \
  --label com.docker.compose.volume=captain-data captain_captain-data
docker run --rm -v OLD_VOLUME:/from:ro -v captain_captain-data:/to alpine cp -a /from/. /to/
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sudo sh -s -- --port 8787
```

Replace `OLD_VOLUME` with your current volume (`docker volume ls`; often `<folder>_captain-data`). Pass the options you used before, such as `--compose-root`. The old volume stays as it was until you delete it, so you can go back with `docker compose up -d` in the old folder. Don't run both at once: they use the same container name and port.

## Updating Captain

Captain asks GitHub about twice a day whether a new release is out (`UPDATE_CHECK=false` turns that off; **Check now** still works), and Docker whether the registry has a newer build of the tag Captain runs, which the daily rebuild produces with fresh security fixes. When a new version is out, the System icon gets a **new** badge, the System page's **Updates** panel says so and shows what it changes, and a `captain_update` event goes to `NOTIFY_WEBHOOK_URL` once per version.

**What an update is about**: the panel shows the release notes of the new version, and of every version in between if you skipped some. After an update, also an automatic one, **What changed** under its result keeps them. They are the notes of the [GitHub releases](https://github.com/aimansam/captain/releases), read in the same check (up to the newest 15). A newer build of the version you already run has none: it only brings fresh system packages.

**Before anything is installed**, the update button opens a preview: Captain asks GitHub and the registry once more, then shows the notes of every version the update includes, or for a newer build a link to the vulnerabilities it fixes. **Update now** only works once that check is done. Automatic updates install without a preview.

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

Running the install script again also upgrades Captain, or run `docker compose pull && docker compose up -d` in Captain's folder. The Updates panel then shows it as **Updated outside Captain**.

## Uninstall

The uninstall script removes Captain's container, network, image and the folder the install script made, and asks before deleting its data volume. A folder the install script didn't create, such as a git clone, is left alone, and so are your other containers.

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/uninstall.sh | sh
# no questions: add  -s -- --yes   (and --purge to delete the data volume too)
```
