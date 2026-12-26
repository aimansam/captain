# Patching images

When an image has fixable vulnerabilities and its maintainer hasn't published a newer build yet, **Patch** makes a fixed copy of it on your host. A newer upstream image is always the better fix when there is one: see [updates](security.md#fixing-an-image).

- [What Patch does](#what-patch-does)
- [The Patch page](#the-patch-page)
- [Using the patched copy](#using-the-patched-copy)
- [App libraries](#app-libraries)
- [Limits and requirements](#limits-and-requirements)

![Patch](patch.png)

## What Patch does

On the **Patch** page (or an image's **Fix packages** tab), **Patch** runs [copa](https://github.com/project-copacetic/copacetic) (bundled in the image) to upgrade its system packages, builds the app-library upgrades on top when there are any (or builds an app-only copy without copa), then scans the result and shows what it fixed and what remains.

The result is one combined tag next to the original, `nginx:1.27-alpine` → `nginx:1.27-alpine-patched`, containing both system and app fixes. With **Switch automatically** ticked (the default), Captain also retags the copy and force-recreates its compose services when the patch finishes, just like **Switch to patched copy**; untick it to review the copy first.

After a switch, Captain watches the recreated containers. If the recreate fails, or one of them exits, restarts or turns unhealthy before it has run for 20 seconds (or while its healthcheck is still starting after `DEPLOY_HEALTH_TIMEOUT_SEC`), the original image is put back and the services are recreated with it. A rolled-back or reverted copy is never switched in again automatically; the switch button still uses it if you choose to. npm upgrades skip devDependencies when the image was installed without them.

## The Patch page

- **Needs attention**: patched copies older than `PATCH_MAX_AGE_DAYS` or with a newer upstream build or version (with **Update**, **Re-patch** and **Revert**), containers still on the old layers (**Retry recreate**), failed patches and failed switches (**Patch again**, **Switch to it**, the log), and copies built but never switched to.
- **Patchable**: every scanned image with fixable system or app packages, with how many each fixes. Images that have a newer upstream build or version are marked **Update available** and left out of **Select all**, since updating is the supported fix. **Patch selected** queues the ticked ones, one at a time; with **Switch automatically** ticked each is switched as its patch completes.
- **In progress**, **Patched copies in use** (age, copa or app build, current or stale, **Re-patch** and **Revert**), **Can't patch** (with the reason) and the **History** of patches, switches and reverts.
- Click an image for its patch drawer: the packages a patch upgrades, the **Patch** button and its options, the last result, how to use the copy and **Revert**.

## Using the patched copy

- Click **Switch to patched copy (retag + recreate)**: Captain retags the copy onto the tags the containers already use and force-recreates those compose services, so no compose file changes. Or add the `docker-compose.override.yml` snippet Captain shows (pinning the service to the patched tag with `pull_policy: never`) and run `docker compose up -d`.
- The previous image for each tag is recorded in Captain's state database (`/data/captain.db`) and kept tagged as `<tag>-original` so it isn't a dangling image; its finding count is shown on the image page, and cleanup hides those backups, and the patched copy itself, while the switch is active. A failed recreate puts the old tags back automatically, and **Revert to original image** restores the original and removes the backup tag (a later `docker compose pull` also brings upstream back).
- If a container can't be recreated (compose files not mounted, or a container started without compose), Captain retags the tag, lists the containers to recreate manually, and marks the patched image *recreate pending*. Vulnerability counts follow the patched copy and the original backup is excluded while the switch is active; recreate the listed containers to run the patched layers.
- Captain does not apply image updates itself; apply newer upstream images through CI/CD or compose, then patch again if needed. If a tag is pulled back to upstream outside Captain, the stale applied record is cleared and counts follow the image actually running; revert an app patch before replacing its image.
- The patched copy exists only on this host, so compose pulls skip it. Patch results survive restarts (an interrupted patch shows as failed), and the patched copy is scanned automatically.
- When the original tag gets a newer build, update to it and patch again if needed. Patched images show as *built here* in the update check.

## App libraries

copa only upgrades system packages. For app libraries, **Patch** runs the upgrade commands as `RUN` steps in a build on top of copa's output, labelled with the base image it was built from, so the combined `<tag>-patched` copy fixes both.

- **Fix packages** still lists one command per library for its package manager (pip, Composer, npm/yarn/pnpm, gem), plus a single terminal line (any terminal with Docker) that builds the same `<tag>-patched` copy manually. When Captain sees a new labelled `<tag>-patched` image it retags and recreates its compose services automatically, even without the page open (you can also switch with the override snippet or the retag + recreate button).
- A **CI patch workflow** snippet on the same page turns the patch into a Dockerfile and a GitHub Actions build of an immutable image, which is the better choice for production. See [CI/CD](ci-cd.md#image-patching-vs-ci-rebuilds).
- Before offering an npm or Python fix, Captain checks that the fixed version runs on the image's runtime (its `engines.node` on the npm registry, its `requires_python` on PyPI) and marks it not fixable otherwise, saying which Node or Python it needs. Images on Node older than 20 aren't app-patched at all.
- `@latest` can jump a major version and break the app, so test the rebuilt copy. Go binaries are compiled in and need the program rebuilt.

## Limits and requirements

- copa upgrades **every** outdated system package, not only the vulnerable ones, the way `apk upgrade` would.
- Supported base systems: Alpine, Debian, Ubuntu, RHEL, Rocky, Alma, CentOS, Amazon Linux, Oracle Linux, Azure Linux / CBL-Mariner, Photon and openSUSE / SLES. Distroless and `scratch` images can't be patched this way.
- If an image sets a custom `TMPDIR` path that only exists at runtime (for example LinuxServer Plex's `/run/plex-temp`), Captain temporarily creates that directory in a derived base image so package post-install scripts succeed during patching, then removes the temporary tag. Image-specific package script failures still show copa's error line; test any patched copy before switching it in.
- copa builds with BuildKit. It uses the one built into Docker, which needs Docker's [containerd image store](https://docs.docker.com/engine/storage/containerd/) (the default on new installs since Docker 29). On older setups, run a BuildKit container and set `COPA_BUILDKIT_ADDR` (for example `docker-container://buildkitd`). Captain says which applies when patching isn't available.
- Patching needs free disk: below `MIN_FREE_DISK_MB` (default 2048) it is refused.
- Patching pulls the base system's packages from its usual mirrors. It's disabled in `READ_ONLY` mode, and copa adds about 30 MB to the image.

When a patch fails or doesn't switch, see [Troubleshooting](troubleshooting.md#patching).
