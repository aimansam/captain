# Troubleshooting Captain

Open the affected image's **Debug details** on the Vulnerabilities page first — it includes the image/tag IDs, applied patch state, containers still on old layers, compose directory/files, and why a project is blocked. Server logs also include `[patch]` diagnostics with the same reasons.

## "Not enough disk space" or copa "no space left on device"

Captain refuses update/patch/rebuild below `MIN_FREE_DISK_MB` (default 2048 MB; set `0` to disable). Free space from **Cleanup** (unused images and build cache), then retry. Check host storage with `df -h /var/lib/containerd /var/lib/docker`.

## Compose files are not reachable / "recreate manually"

Captain needs the compose directory mounted read-only at the same path inside the container. Add the project folder to Captain's bind mounts, for example:

```yaml
volumes:
  - /home/king/flaghuntx:/home/king/flaghuntx:ro
```

Restart Captain, then open the image and click **Retry recreate**. Containers started with plain `docker run` have no compose project; recreate them manually with the same options or replace them with a compose project.

## Updates are advisory

Captain no longer has **Update all** or automatic/scheduled updates; apply newer images through your CI/CD pipeline or compose and use **Patch** when no newer image exists. Newer versions (including `latest`) need a compose tag change; Captain only reads registry metadata and compare-scans. **Captain itself** is different: it updates from the **Updates** panel on its System page (see the README's *Updating Captain*).

## Image replaced outside Captain / vulnerability counts changed

Pulling or updating through `docker compose pull` replaces a patched tag with the upstream image. Revert an app patch before replacing its image. If a tag is changed outside Captain, stale applied state is cleared automatically and counts follow the image that is actually running.

## Patch failed

Check the patch result's **log** link (when the job is still in history) or server logs:

- `image reference ...` / `object required`: untagged local images are normalized to `<name>:latest`; ensure the image tag is valid.
- `copa can't patch ...` / distroless: only Alpine, Debian/Ubuntu, RHEL-family, Amazon/Oracle/Azure Linux, Photon and SUSE families are supported.
- Custom `TMPDIR` missing at build time (e.g. Plex `/run/plex-temp`): Captain creates a temporary prepared base automatically; the temporary tag is removed after the patch.
- `composer install`/package post-install failures: those are image-maintainer build issues, not copa; use a newer upstream image or fix the image build.

## App patch did not switch

The generated terminal command builds the single `<tag>-patched` image and adds the origin/base label Captain watches for. Captain retags and recreates automatically within ~10 seconds; if nothing happens:

- Run the command from the image page for the currently running image (not an `-original` backup tag).
- Check the command succeeded and `docker image inspect <tag>-patched` exists with label `captain.app-patch-base=<image ID>`.
- Open the image page and check **Debug details**; compose paths may still need mounting, or the container may be standalone.
- Images built by an older Captain command (without the label) need one click on **Switch to patched copy**.

## "no such job" or log link missing

Captain keeps the newest 20 rebuild/update job logs. After that, old log links are hidden; the action still appears under **System → Activity** with its status/error summary.

## Container restarting after update

Check its logs (`docker logs <name>`). Common causes are changed file ownership or user IDs in a newer upstream image (for example Grafana UID 472), missing runtime directories, or a configuration migration. Fix ownership/config, then restart.

## Patched copy rolled back after switching

After a switch Captain watches the recreated containers for about 20 seconds. If one exits, restarts or turns unhealthy, the original image goes back on the tag, the services are recreated with it and **Activity** shows the switch as rolled back with the reason. The patched copy stays in Docker but is not switched in again automatically. Check why it failed with `docker logs <container>` (often an app library that needs a newer Node or Python than the image has), then update the image instead, or switch on purpose to retry. With `DEPLOY_HEALTH_CHECK=false` the check is skipped, for deploys too.

## Patch backup / untagged images

Replaced images are kept under `<tag>-original` backup tags and hidden from Cleanup while the switch is active, and so is the patched copy the tag points at, even when no container runs it yet (a project whose compose folder isn't mounted waits for you to recreate it). A `-original` tag is never treated as an image's name, and if a switched tag disappears altogether Captain puts the original image back on it. Use **Rollback/Revert** to restore them; once reverted, the backup tag is removed.

Versions before this fix could leave extra backup tags behind:

- **`<tag>-original-original`** pointing at the same image as `<tag>-original`: an extra name, safe to drop with `docker image rm <repo>:<tag>-original-original` (it only removes the tag while the image has another one).
- **A chain like `app:latest-original-original-…`**: a patch whose containers were never recreated lost its patched copy (Cleanup offered it as unused), and each later patch was named after the backup. Put the image the container runs back on its real tag (`docker tag <running image id> app:latest`), remove the chain's tags with `docker image rm`, then revert or patch the image again from Captain. Mount the project's compose folder (re-run `install.sh`, or the Settings page) so Captain can recreate it.
 Stop or remove containers still running old layers (marked **recreate pending**) so the patch takes effect and old images can be cleaned up.

## Signing in and the setup code

- **Where's the setup code?** A Captain with no password prints it when it starts: `docker logs captain` and look for the last `Setup code:` line. `install.sh` prints it too.
- **"Too many wrong setup codes"**: after 5 wrong tries Captain makes a new code and prints it in its log; run `docker logs captain` again and use the newest one.
- **"Captain is already set up"**: a password exists (from the setup, the Settings page or `ADMIN_PASSWORD`); sign in with it.
- **Forgot the password**: `docker exec captain node src/reset-password.js`, then `docker restart captain`. Captain then takes `ADMIN_PASSWORD` again if your `.env` has one, or prints a new setup code.
- **Everyone was signed out**: changing the password signs out every other browser. Sessions otherwise survive restarts, since Captain keeps its session key in `/data`; a new data volume (or a changed `SESSION_SECRET`) signs everyone out.

## "compose directory … is gone" / a project that can't be rebuilt or patched

Captain recreates containers with their own compose files. When it can't read them, rebuild, patch switches and the compose editor can't reach them. The Compose tab says which case it is:

- **On the host, not mounted in Captain**: the files are still there, in a folder Captain doesn't see. **How to mount** shows the volume line to add to Captain's compose file; an `install.sh` install finds the folder when you run the script again or apply the Settings page's container settings with every project found.
- **Compose files gone: moved or deleted**: press **Adopt**: Captain writes a new compose file from what the containers run, for you to review, into the stacks folder.
- **Captain's own: changed on the Settings page**: Captain's own folder (`/opt/captain` for an `install.sh` install) isn't mounted in it on purpose. Change its container settings on the Settings page.
- **Captain can't see this folder**: Docker couldn't say either way (for example when Captain doesn't run in a container). Mount it if the files are there, or adopt it if they're gone.

To tell the first two apart, Captain asks Docker to create (never start) a container from its own image with the compose file mounted read-only: Docker refuses for a path that isn't on the host. The container is removed at once and labelled `captain.probe`; any left behind by a crash are removed when Captain starts.

## Rebuild fails with "Captain can't see …" / "lstat …: no such file or directory"

The compose file builds from a folder Captain doesn't see, most often a build context outside the project's own folder (`context: ..`). An `install.sh` install finds and mounts those folders from 0.14.4 on: run install.sh again, or apply the Settings page's container settings with every project found. Otherwise mount that folder, or one above it, at the same path.

## Captain's Update finished but the version didn't change

On an `install.sh` install, Captain 0.14.2 and older recreated itself from the version it already ran, and then said it was the newest: the update helper took the tag from Captain's image instead of `.env`. Run install.sh again once (`curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sudo sh`): it keeps your options and starts the newest version, and from then on Update in Captain works.

## Debugging checklist

1. Note the image tag and ID, action kind/time, and error summary.
2. Expand **Debug details** and copy it.
3. Check `docker ps -a` for container state and `docker logs <container>`.
4. Check `df -h` and `docker system df` for storage.
5. Check Captain logs for `[patch]` lines and job output.
6. If a second same-tag build exists, verify whether it was built from the current deploy tag or a backup tag.
