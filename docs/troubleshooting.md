# Troubleshooting Captain

Start with the details Captain already has. The affected image's **Debug details** on the Vulnerabilities page show the image and tag IDs, the applied patch state, containers still on old layers, the compose folder and files, and why a project is blocked. Captain's own log (`docker logs captain`) has `[patch]` lines with the same reasons, and **System → Activity** has every action with its error and log link.

- [Install and update](#install-and-update)
- [Signing in and the setup code](#signing-in-and-the-setup-code)
- [HTTPS](#https)
- [Compose projects and Rebuild](#compose-projects-and-rebuild)
- [Patching](#patching)
- [Containers](#containers)
- [Debugging checklist](#debugging-checklist)

## Install and update

### "Captain is already being recreated" but nothing is updating

Captain 0.15.1 and older waited for ever on an update whose helper container (`captain-self-update`) was removed before it reported back, and refused every later update with this message until Captain restarted: `docker restart captain`, then press **Update** again. From 0.15.2 Captain notices within a minute, records the update as failed and lets you start it again.

### Captain's Update finished but the version didn't change

On an `install.sh` install, Captain 0.14.2 and older recreated itself from the version it already ran, and then said it was the newest: the update helper took the tag from Captain's image instead of `.env`. Run install.sh again once (`curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sudo sh`): it keeps your options and starts the newest version, and from then on Update in Captain works. See [Updating Captain](install.md#updating-captain).

### "Not enough disk space" or copa "no space left on device"

Captain refuses to update, patch or rebuild below `MIN_FREE_DISK_MB` (default 2048 MB; `0` turns the check off, on the Settings page's Patching tab). Free space with **Cleanup** (unused images and build cache), then retry. Check the host's storage with `df -h /var/lib/containerd /var/lib/docker` and `docker system df`.

### Images aren't updated automatically

That's by design: Captain shows newer builds and versions of your images, and what they would fix, but applies them only when you do (through the compose editor, **Rebuild** with pull, your CI/CD pipeline or `docker compose pull`). See [Fixing an image](security.md#fixing-an-image). Captain itself is the exception: it can [update itself](install.md#updating-captain).

## Signing in and the setup code

- **Where's the setup code?** A Captain with no password prints it when it starts: `docker logs captain` and look for the last `Setup code:` line. `install.sh` prints it too.
- **"Too many wrong setup codes"**: after 5 wrong tries Captain makes a new code and prints it in its log; run `docker logs captain` again and use the newest one.
- **"Captain is already set up"**: there is an admin account already; sign in with its username and password.
- **"Choose your username" after updating from 0.15**: pick any username and enter the password you had. You do this once; after that you sign in with both.
- **Forgot your password**: another admin sets a new one with **Settings → Users → ⋯ → Set a new password**. Without another admin, run `docker exec captain node src/reset-password.js` and then `docker restart captain`: it prints your username and a new password. With several admins, add the username at the end of the first command.
- **"wrong username or password"**: also the answer for an account that was turned off.
- **A page or button is missing, or "Only an admin can do this"**: your role doesn't include it. See [who may do what](settings.md#users-and-roles).
- **Everyone was signed out**: a new password signs that user out in every other browser. Sessions otherwise survive restarts, since Captain keeps its session key in `/data`; a new data volume (or a changed `SESSION_SECRET`) signs everyone out.
- **Locked out behind a reverse proxy**: set `TRUST_PROXY` (see [Settings](settings.md#access-and-sign-in)), or every visitor shares the proxy's address and one person's failed logins block everyone for 15 minutes.
- **Single sign-on still asks for the password**: run `docker logs captain 2>&1 | grep 'Single sign-on'`. Captain takes the header only from the address in `TRUST_PROXY`, and the log line says which address it came from. Since 0.15.3, `TRUST_PROXY=1` or `true` isn't enough for single sign-on. See [Settings](settings.md#api-tokens-and-single-sign-on).

## HTTPS

- **The browser warns "Your connection is not private"**: that's Captain's own certificate, which the browser doesn't know yet. Check its fingerprint against `docker logs captain 2>&1 | grep 'HTTPS certificate'`, then accept it, or trust it on the device: **Settings → Access → Download Captain's certificate**. See [HTTPS](install.md#https).
- **The warning came back after the host's address changed**: the certificate is made for the address `install.sh` found. Run `install.sh` again: it adds the new address, and Captain makes a new certificate from the same authority, so a device that trusts it needs nothing new.
- **"The certificate isn't made for this name"** on Settings → Access, or a warning for one name only: add it with `install.sh --https-host NAME`.
- **A reverse proxy gets a redirect or "Captain is served over HTTPS"**: it talks plain http to Captain. Point it at `https://captain:8787` with certificate checks off, or run `install.sh --no-https`.
- **`curl` or a script fails**: use `https://`, with `--cacert captain-ca.crt` (from Settings → Access, or `docker cp captain:/data/tls/ca.crt .`), or `-k` to skip the check.
- **Captain doesn't start with "HTTPS: …"**: with `HTTPS_CERT_FILE`/`HTTPS_KEY_FILE` set, the files must be readable inside the container and the key must belong to the certificate. Remove both to go back to Captain's own.

## Compose projects and Rebuild

### "compose directory … is gone" / a project that can't be rebuilt or patched

Captain recreates containers with their own compose files. When it can't read them, rebuild, patch switches and the compose editor can't reach them. The Compose tab says which case it is:

- **On the host, not mounted in Captain**: the files are still there, in a folder Captain doesn't see. **How to mount** shows the volume line to add to Captain's compose file; an `install.sh` install finds the folder when you run the script again or apply the Settings page's container settings with every project found.
- **Compose files gone: moved or deleted**: press **Adopt**: Captain writes a new compose file from what the containers run, for you to review, into the stacks folder.
- **Captain's own: changed on the Settings page**: Captain's own folder (`/opt/captain` for an `install.sh` install) isn't mounted in it on purpose. Change its container settings on the Settings page.
- **Captain can't see this folder**: Docker couldn't say either way (for example when Captain doesn't run in a container), or Captain is in `READ_ONLY` mode, where it doesn't ask. Mount it if the files are there, or adopt it if they're gone.

To tell the first two apart, Captain asks Docker to create (never start) a container from its own image with the compose file mounted read-only: Docker refuses for a path that isn't on the host. The container is removed at once and labelled `captain.probe`; any left behind by a crash are removed when Captain starts.

### "recreate manually"

A patch switch or revert retags the image, then recreates the containers with their compose files. When those aren't mounted, Captain lists the containers to recreate yourself. Mount the project's folder at the same path (run `install.sh` again, or see [Mounting project folders by hand](install.md#mounting-project-folders-by-hand)):

```yaml
volumes:
  - /srv/stacks/my-app:/srv/stacks/my-app    # add :ro if Captain should only rebuild, not edit
```

Then open the image and click **Retry recreate**. Containers started with plain `docker run` have no compose project; recreate them yourself with the same options, or [adopt](compose.md#missing-compose-files-and-adopt) them into a compose project.

### Rebuild fails with "Captain can't see …" / "lstat …: no such file or directory"

The compose file builds from a folder Captain doesn't see, most often a build context outside the project's own folder (`context: ..`). An `install.sh` install finds and mounts those folders from 0.14.4 on: run install.sh again, or apply the Settings page's container settings with every project found. Otherwise mount that folder, or one above it, at the same path.

### Rebuild fails with "dependency failed to start" or "is unhealthy"

A service the project depends on didn't become healthy, so Compose stopped. The job summary names it; check its logs (`docker logs <container>`). A common cause is an image tag changed to a newer major version whose data format differs from the one on disk (a database such as PostgreSQL refuses to start on an older version's data). Put the previous file back from the editor's **History** and rebuild.

### "no such job" or log link missing

Captain keeps the newest 20 rebuild and update job logs. After that, old log links are hidden; the action still appears under **System → Activity** with its status and error summary.

## Patching

### Patch failed

Check the patch result's **log** link (while the job is still kept) or Captain's log:

- `image reference ...` / `object required`: untagged local images are normalized to `<name>:latest`; make sure the image tag is valid.
- `copa can't patch ...` / distroless: only the base systems listed in [Patching images](patching.md#limits-and-requirements) can be patched.
- Custom `TMPDIR` missing at build time (e.g. Plex `/run/plex-temp`): Captain creates a temporary prepared base automatically; the temporary tag is removed after the patch.
- `composer install` or package post-install failures: those are build problems in the image itself, not copa; use a newer upstream image or fix the image build.

### App patch did not switch

The generated terminal command builds the single `<tag>-patched` image and adds the origin label Captain watches for. Captain retags and recreates automatically within about 10 seconds; if nothing happens:

- Run the command from the image page for the image that is running now (not an `-original` backup tag).
- Check the command succeeded and `docker image inspect <tag>-patched` exists with label `captain.app-patch-base=<image ID>`.
- Open the image page and check **Debug details**; the compose folder may still need mounting, or the container may be standalone.
- Images built by an older Captain command (without the label) need one click on **Switch to patched copy**.

### Patched copy rolled back after switching

After a switch Captain watches the recreated containers for about 20 seconds. If one exits, restarts or turns unhealthy, the original image goes back on the tag, the services are recreated with it and **Activity** shows the switch as rolled back with the reason. The patched copy stays in Docker but is not switched in again automatically. Check why it failed with `docker logs <container>` (often an app library that needs a newer Node or Python than the image has), then update the image instead, or switch on purpose to retry. With `DEPLOY_HEALTH_CHECK=false` the check is skipped, for rebuilds too.

### Image replaced outside Captain / vulnerability counts changed

Pulling through `docker compose pull` replaces a patched tag with the upstream image. Revert an app patch before replacing its image. If a tag is changed outside Captain, the stale patch record is cleared automatically and counts follow the image that is actually running.

### Patch backups and untagged images

Replaced images are kept under `<tag>-original` backup tags and hidden from Cleanup while the switch is active, and so is the patched copy the tag points at, even when no container runs it yet (a project whose compose folder isn't mounted waits for you to recreate it). A `-original` tag is never treated as an image's name, and if a switched tag disappears altogether Captain puts the original image back on it. Use **Revert** to restore them; once reverted, the backup tag is removed. Stop or remove containers still running old layers (marked **recreate pending**) so the patch takes effect and old images can be cleaned up.

Older versions could leave extra backup tags behind:

- **`<tag>-original-original`** pointing at the same image as `<tag>-original`: an extra name, safe to drop with `docker image rm <repo>:<tag>-original-original` (it only removes the tag while the image has another one).
- **A chain like `app:latest-original-original-…`**: a patch whose containers were never recreated lost its patched copy (Cleanup offered it as unused), and each later patch was named after the backup. Put the image the container runs back on its real tag (`docker tag <running image id> app:latest`), remove the chain's tags with `docker image rm`, then revert or patch the image again from Captain. Mount the project's compose folder (run `install.sh` again, or use the Settings page) so Captain can recreate it.

## Containers

### Container restarting after an update

Check its logs (`docker logs <name>`). Common causes are changed file ownership or user IDs in a newer upstream image (for example Grafana's UID 472), missing runtime folders, or a configuration migration. Fix the ownership or configuration, then restart it. If it came from a rebuild with the health check on, Captain has already put the previous image back: see **Activity**.

## Debugging checklist

1. Note the image tag and ID, the action kind and time, and the error summary.
2. Expand **Debug details** and copy it.
3. Check `docker ps -a` for the container's state and `docker logs <container>`.
4. Check `df -h` and `docker system df` for storage.
5. Check Captain's log (`docker logs captain`) for `[patch]` lines and job output.
6. If a second build of the same tag exists, check whether it was built from the tag in use or from a backup tag.
