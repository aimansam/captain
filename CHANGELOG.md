# Changelog

## Unreleased

- **A new look, in the app and on the website**: a black menu, plain white (or near-black) pages with thin outlines, and colour only where it means something. The menu is grouped into Run, Secure and Manage, search sits in the middle of the top bar, and theme, text size, password and log out are in one account menu. The tab icon is black and white too, and turns with your system's theme.
- **Buttons, fields, tick boxes, tables, menus, windows and side panels match everywhere.** Each window has one clear button for what it does, red when it deletes something, and on a phone it opens from the bottom edge.
- **The Dashboard sorts Needs attention** into Now, Soon and When you have time.
- **Security and Patch are easier to read.** An image's name has a line to itself, so it is no longer cut off by its labels; who can reach it is in the line below, next to its containers. Config checks are grouped into High, Medium, Low and Accepted, and name the containers without opening. Updates is one list instead of three. The Overview has the score beside what lowers it, and its bars now show how much each part takes off.
- **Patch this image comes first** in an image's Fix packages tab and on the Patch page, above the lists of packages.
- **Compose lists what needs you first**: projects whose files Captain can't reach are in a group at the top, with the button that solves it. Starter templates show their file before you use one.
- **Ports and Cleanup are calmer**: one table with the counts on its filters, a grey dot for what is stopped, and in Cleanup each warning under the name it belongs to.
- **Settings are easier to scan**: a panel for each subject, switches instead of tick boxes, and a note only on values that aren't the default. The save bar appears when there is something to save, and on a phone it no longer hides behind the menu.
- **System says more with less**: Docker's disk use as a list with shares, its protection in words, and Activity by what was done to what, with failures in red.
- **Sign-in and the first setup** have the new look, and the setup window no longer jumps in size at every step.
- **Containers says what is wrong first**: an unhealthy or failed container is named in red, one you stopped yourself stays grey.
- **Fixed: pages, tables and the top bar could run too wide** with larger text or in a small window. Tables now stack when they run out of room.
- **Fixed: line numbers in the compose editor drifted away from their lines** further down the file.
- **Fixed: the Ports table was cut off on a phone.**
- **Fixed: the number of critical findings was hard to read** on the Patch page in the dark theme.
- **Fixed: some links had the browser's default blue or purple** instead of Captain's colour: "Fix" and "Scan them" on the Security page, "System → Activity" under Changes, and the project names under Recent changes on the Compose page.

## 0.21.2

- **The Dashboard says what its number of updates covers**, for example "2 checked, 6 built here, 1 new major". Images you build on this host have no registry to compare with, and a new major version is mentioned but not counted. The Updates page says the same when it finds nothing newer.
- **Fixed: the Updates page listed a new major version under "Newer version"** when the image also has a `latest` tag. It is under "New major version only" again.
- **Fixed: the number of updates dropped to 0 while images were being checked again.** The last result now stands until the new one is in.

## 0.21.1

- **Fixed: Cleanup offered dangling images that Docker can't delete**, and then reported "0 MB" without saying why. An image that a container uses, even a stopped one, is now listed with the names of those containers. Tick them in the same cleanup and the image goes too.
- **Fixed: Cleanup counted some tagged images as dangling** with Docker's containerd image store. They are listed under Unused images by their tag once nothing uses them.
- **Fixed: Cleanup on a phone** cut container and image names off after a few letters, and rows ran past the edge.

## 0.21.0

- **See what ships before you update Captain.** The update button now opens a preview: Captain checks once more what is out, then shows the release notes of every version the update includes. For a newer build of the version you run, it says so and links to the vulnerabilities it fixes. **Update now** works once that check is done.
- **Fixed: the Updates panel showed an old update as the last one** when Captain was updated on the host since (compose or the install script). It now shows **Updated outside Captain** with the versions, the time and what changed.
- An update to a newer build says so: "Update to the newest build of 0.17.1" instead of "0.17.1 → the newest build".

## 0.20.0

- **The security score now reacts to what matters.** It used to give each area a fixed number of points, so a privileged container, a published database or even an open Docker API still scored about 95, an A. Now every problem takes a percentage of what is left, depending on how serious it is, how many there are, whether there is a fix and whether the network can reach it. **Your score will probably drop with this update, without anything having got worse**: earlier days are drawn faintly and not compared with.
  - One high config finding means a B at best, three on one container a C at best, and Docker's API open without encryption an F.
  - An image with 50 critical vulnerabilities now costs more than one with 5, and high findings without a fix count a little.
  - Images that aren't scanned cost by their share: none scanned is a C at best.
  - Security → Overview shows what each problem takes, in percent. In `/api/security/score`, `risk` (percent) replaces `points`, `weight`, `lost` and `max`, and `gradeLimit` is gone.

## 0.19.1

- **Read-only mode only reads from Docker.** With `READ_ONLY=true`, actions were refused, but Captain still did a few things by itself. All of them are off now, and Captain's Docker connection refuses anything but reads in that mode:
  - At startup it could add `-original` backup tags to images it had patched before. They are added at the next start without read-only mode.
  - After a restart it could roll back a patch switch whose health check was cut short, which recreates containers. The switch is now left as it is, with a line in the log.
  - It created, and removed at once, a container to see whether compose files outside its folders still exist. The Compose page now says it can't see the folder.
  - Opening Settings → Container ran a short-lived helper container. The tab now says why it's empty.

## 0.19.0

- **Scheduled scans are on by default.** Captain scans every image again once a day, so vulnerabilities published since the last scan show up by themselves. Change the hours in Settings → General, or set 0 to turn it off (`SCAN_INTERVAL_HOURS`). **Already installed?** Your compose file passes the old default, 0, so nothing changes until you save 24 in Settings → General. Security → Overview links there when scans are old and the schedule is off.
- **The Dashboard has tabs.** **Overview** has the figures, what needs attention, the security score and recent activity. **Resources** has the ten busiest containers by CPU and by memory, and your compose projects.
- **The System page has tabs**: **Overview** (disk and Docker), **Captain** (version, updates and backup) and **Activity**. Old links still work.
- **Starter templates moved from Security → Updates to the Compose page.** **Use** opens a new project with the template filled in, and they can still be copied.

## 0.18.3

- **Scheduled scans scan again.** With **Scan every image again every** set, Captain skipped every image that had a result, so nothing was ever scanned twice. It now scans each image again once its last scan is that old, also when Captain restarted in between.
- **Scan all** scans images again when their last scan is more than a day old. It used to skip them for good.
- **Images are checked for updates once a day.** Captain asks each image's registry for newer builds and versions; it never pulls or updates anything. Change the hours in Settings → General, or set 0 to turn it off (`IMAGE_UPDATE_CHECK_HOURS`).
- **The Overview says when scans are old**: how many images were last scanned more than a week ago, so newer vulnerabilities aren't counted. A failed scan no longer makes old findings look new.

## 0.18.2

- **No A while a critical vulnerability can be reached from the network.** A critical without a fix costs few points, as there is nothing to install yet, so a setup could be graded A with one exposed. The grade now stays at B until it's gone or the container isn't reachable, and the Overview names the image. The score's number doesn't change.
- The **Refresh** button on Security → Overview no longer covers the text next to it, and on phones the text gets the full width.

## 0.18.1

The security score no longer moves when nothing about your setup changed.

- **Scanning an image again doesn't lift the score any more.** Its findings weren't counted until the scan was done, so **Scan all** could show close to 100 for a while, and save that in the trend. The last finished scan now counts until then, also when the new one fails.
- **Captain remembers the newer builds it found.** The results of **Check for updates** were lost when Captain restarted, and their points came back. The Overview also says when images haven't been checked yet, instead of giving full marks without a word.
- **An update of Captain doesn't look like progress.** 0.18.0 stopped counting stopped containers, which could show as "+69 since last week". Days scored another way are no longer compared, and the trend draws them faintly.
- **The points of each item add up to what its part lost.** They were shown before the part's limit was applied, so they came to more.

## 0.18.0

Better config checks. After this update you may see new high findings: the risks were there before, Captain just didn't see them.

- **More ways to control Docker are caught.** Mounting a folder that holds the Docker socket (`/run`, `/var/run` or `/`) gives the same control as the socket, even read-only. So are system paths below the top level (`/etc/cron.d`, `/root/.ssh`, `/var/lib/docker/volumes`...).
- **The fix for a container with `/` mounted no longer suggests `:ro`**, which hid the finding and left the risk.
- **Accepting a risk covers only what you accepted.** Captain now writes the port, path, device or capability into the label (`port-all-interfaces:80`), so a port opened later is a new finding. Labels you already have keep accepting the whole check. The **Changes** tab shows each new port or path as well.
- **Only running containers count in the score.** Findings on stopped ones are listed in their own section. If you have many stopped containers, your score goes up without anything having changed.
- **New checks**: raw disk and memory devices, databases set to allow no password, the Docker API's port (2375, high), `docker run -P`, `SYS_RAWIO` and `BPF`, `systempaths=unconfined`, and a Docker daemon whose API is open without encryption.
- **New high findings go to the notification webhook** as `config_findings`, each one once.

## 0.17.1

Security fixes. Update soon, above all if other people have an account on your Captain.

- **Guessing passwords is limited for people with an account too.** Signing in cleared every wrong password counted for that address, so someone with any account could guess an admin's password without end. It now clears only the wrong ones for the username that signed in.
- **An image can't speak for you any more.** Docker copies an image's labels onto its containers, so an image could mark its own risks as accepted, or pose as one of your Compose projects and have **Rebuild** start its compose file. Captain now ignores its own and Compose's labels when they only came with the image. If you set `captain.security.ignore` in a Dockerfile, set it on the container instead (`labels:` in the compose file): until then those findings count as open again.
- **Patching is safe with oddly named folders.** A folder name inside an image could add commands to the build that patches it. Captain writes no upgrade command for such names now, and says so.
- **Unfinished connections are closed after 30 seconds** when Captain serves HTTPS. They stayed open for good, so enough of them could stop Captain from answering.
- **Signing out ends the session on the server**, so a copy of the cookie is no use afterwards.
- Pages run scripts from Captain itself only, cells in the Activity CSV can't act as spreadsheet formulas, and `/healthz` no longer shows the Docker and Trivy versions.

## 0.17.0

- **See what an update is about before you press Update**: the System page's Updates panel shows the release notes of the new version, and of any versions you skipped. After an update, also an automatic one, **What changed** under its result shows what it brought.
- **Fixed on phones**: pages such as Security → Updates and Settings → Container no longer scroll sideways.

## 0.16.1

- **Captain is served over HTTPS** on the Settings page shows as on when Captain serves HTTPS itself. It was unticked before, although the sign-in cookie was already sent over HTTPS only.

## 0.16.0

- **Everyone signs in with a username and password.** The first time you open Captain after this update, **choose your username** and enter the password you already use. Scripts that sign in through `/api/login` have to send `name` too, and work again once you've done that.
- **Users and roles**: add people in the new **Settings → Users** tab. A **viewer** looks and changes nothing, an **operator** also starts, stops, rebuilds, scans, patches and cleans up, and an **admin** does everything. Each person sees only the pages and buttons their role allows and can change their own password by pressing their name at the top. A role change or turning an account off works at once, and the last admin always stays one.
- **`ADMIN_PASSWORD` and `install.sh --password` are gone.** A new install makes its first admin in the browser, with the setup code. An existing one asks for its password once, when you choose your username; after that you can delete `ADMIN_PASSWORD` from `.env`.
- **Forgot your password?** `docker exec captain node src/reset-password.js` now prints your username and a new password, and makes the first admin if there is none yet.
- **Activity shows who did what**: every action says which user, API token or webhook started it, also in the JSON and CSV exports. The CSV has a new last column, `by`.
- **Starting, stopping and restarting containers is in Activity too**, with a **Containers** filter, as are starting or stopping a project and changing Start on boot.
- **Roles from single sign-on and API tokens show in the web app**: someone signed in as a viewer no longer sees buttons that would be refused.

## 0.15.4

- **New API and webhook tokens can be copied**: a token you generate on the Settings page is readable until you save it, **Copy** says whether it worked, and it also works where the browser blocks the clipboard (plain http). The page reminds you to copy it first, since Captain never shows it again.

## 0.15.3

- **Security: stricter permission checks** for viewer and operator API tokens and single sign-on roles. If you use either, update now, then make new API and webhook tokens. Installs that only use the password aren't affected.
- **Security: single sign-on only from the proxy.** Captain accepted the sign-on header from any address once `TRUST_PROXY` was set; now it must come from the address in `TRUST_PROXY`. **If you use single sign-on with `TRUST_PROXY=1` or `true`, set it to the proxy's address or subnet**, or Captain asks for the password again.
- **Wrong API and webhook tokens are limited**: 10 different ones within 15 minutes block tokens from that address until the time is over. Signing in with the password isn't affected.
- **Captain's database is readable by its owner only** (it can hold API tokens saved on the Settings page).
- API paths are exact now: `/api/containers/` or `/api/Containers` is a 404.
- **A website** at https://captain.aimansam.my/: a landing page, with the docs moved under [/docs/](https://captain.aimansam.my/docs/). Old docs links are sent on to their new address.

## 0.15.2

- **An update whose helper disappeared no longer blocks the next one**: when the `captain-self-update` container went away before reporting (removed by hand or by a cleanup, Docker restarted), Captain waited for it for ever and refused every update and settings change as "already being recreated" until it restarted. It now records that update as failed after a minute, so **Update** works again.

## 0.15.1

- **The sidebar starts wide**, with its labels; narrowing it is still remembered.
- **Security tabs in a new order**: Overview, Vulnerabilities, Updates, Config checks, Changes.

## 0.15.0

- **HTTPS by default**: a new install.sh install serves HTTPS on its port with Captain's own certificate, made for the host's LAN address and name and renewed by itself, and sends plain http from other machines on to https. Settings → Access has the certificate to download and the steps to trust it on each system; its authority can only vouch for private addresses and local names. `--no-https`, `--https-host NAME` and a switch on Settings → Container; `HTTPS_CERT_FILE`/`HTTPS_KEY_FILE` take your own certificate. Existing installs stay on http until `install.sh --https` or the switch.
- **A docs site** at https://aimansam.github.io/captain/, with search, built from the same pages as `docs/`.
- **A shorter README** with a download count badge: the long security notes moved to the Security doc and the comparison with other tools to the feature tour.
- **The repo's `docker-compose.yml` passes every setting on from `.env`** too, like the file install.sh writes since 0.14.7: tokens, single sign-on, the health check, rollout and the rest, each only when it's set.

## 0.14.7

- **Every setting works in an install.sh `.env`**: the compose file install.sh writes passed on only eleven variables, so API tokens, single sign-on, the health check, rollout and the other settings added to its `.env` never reached Captain. It now passes all of them (each only when it is in `.env`, so Captain's defaults still apply), and install.sh ignores Captain's variables exported in your shell, so an exported `PORT` can't change Captain's port. Run install.sh again once to get the new compose file.
- **Docs reorganized**: the README is a short overview with a quick start, and the details moved to pages of their own: install and update, a feature tour, security, patching, compose projects, and settings with every environment variable (the README table had only 13 of them). Troubleshooting is grouped by area, the CI webhook and backup pages are corrected, and the README's roadmap section gave way to `roadmap.md`.

## 0.14.6

- **Settings is in tabs**: General, Patching, Access, Notifications and Container, each one column, instead of one long two-column page. Each tab has its own link (`#/settings/container` and so on), and Compose's **How to mount** opens the Container tab. Unsaved changes are kept across tabs, with a dot on each tab that has some and one **Save** for all. The API tokens moved to Access, next to the password.

## 0.14.5

- **A failed rebuild's summary names the real error**: when a service's `depends_on` never got healthy, the summary quoted a build warning instead (pip's "conflicting behaviour" read as a conflict). It now says which container didn't become healthy, that the ones depending on it weren't started, and to check its logs.

## 0.14.4

- **Rebuild works for projects that build from outside their folder**: `install.sh` and the Settings page's "every project found" mounted only each project's own folder, so a compose file in `deploy/` that builds from `..` failed to rebuild with `lstat …: no such file or directory`. They now also mount the folders a project builds from, found with `docker compose config`. The error names the folder Captain can't see and says to mount it.
- **Compose projects start collapsed on the Containers page**: each project is one row with its running count and actions; click it to see its containers. Standalone containers stay open, and searching opens every group.

## 0.14.3

- **Updating an `install.sh` install from Captain works again**: the update helper runs from Captain's own image, whose `CAPTAIN_VERSION` variable beat the tag in `.env`, so Update recreated Captain from the version it already ran (and then said it was the newest). The helper now runs Compose with a clean environment. An install still on 0.14.2 or older updates once by running install.sh again; from then on Update in Captain works.

## 0.14.2

- **Fewer "gone" by mistake on the Compose tab**: a project in a folder that Captain's own image also has, such as `/opt` or `/home`, was called gone without asking Docker; Captain now trusts what it sees only in folders mounted from the host. Captain's own project in an `install.sh` install (`/opt/captain`, not mounted in it on purpose) now says it's changed on the Settings page, instead of gone.

## 0.14.1

- **The Compose tab says where a project's files are**: a project whose compose files Captain can't read now says in its row whether they are **on the host, not mounted in Captain** or **gone: moved or deleted**, instead of only in a tooltip. Captain asks Docker to tell the two apart (a container from its own image that mounts the file read-only, never started and removed at once). A project whose files are still on the host gets **How to mount**, with the line to add to Captain's compose file, instead of **Adopt**, and adopting it is refused: before, Adopt was offered for a folder that just wasn't mounted

## 0.14.0

- **Adopt into Compose**: a compose project whose compose files were moved or deleted on the host (so Captain couldn't rebuild, patch or recreate it) gets an **Adopt** button on the Compose tab. Captain writes a `compose.yaml` from what its containers run (image, command, environment, ports, volumes, networks, restart policy, limits, healthcheck, labels), keeping only what differs from the image and keeping volume and network names so the data stays. Environment values go in a private `.env`. You review and edit both, `docker compose config` checks them, and **Adopt and deploy** puts them in the stacks folder and runs `docker compose up -d`, which takes over the containers under the same project name. Afterwards it's a project like any other
- A project whose folder is gone now says so ("moved or deleted on the host") instead of asking you to mount it, when Captain can see the folder it was in
- New `.env` files written by Captain are readable only by their owner
- **Fixed: a patch could keep re-patching its own backup**: when a switch couldn't recreate the containers (their compose folder isn't mounted in Captain), the patched copy looked unused and Cleanup offered to remove it. Removing it made Captain forget the switch with the original image named only by its `-original` backup tag, and the next patch was named after that tag, adding another `-original` each round (`app:latest-original-original-…`). Cleanup now keeps the patched copy of an active switch, a `-original` tag is never used as an image's name, and a switched tag that disappeared gets the original image back. Leftover `-original-original` tags from earlier versions can be removed by hand; see the troubleshooting guide
- Docs: troubleshooting covers signing in and the setup code, and no longer says Captain can't update itself; the backup guide lists what backups leave out; the architecture code map and roadmap include the Settings page, first-run setup and self-update

## 0.13.0

- **No `.env` needed**: Captain starts with just the Docker socket and its data volume. Without `ADMIN_PASSWORD`, it prints a one-time setup code in its log (`docker logs captain`); open Captain, enter the code and pick your password, and the guided setup follows. The code works once, and after 5 wrong tries Captain replaces it and prints the new one in its log. Without `SESSION_SECRET`, Captain makes a session key and keeps it in its data volume, so sign-ins survive restarts. `install.sh` no longer generates a password: it writes only Captain's container settings to `.env` and prints the setup code (`--password` still sets one up front). Existing `.env` files keep working unchanged. Resetting a forgotten password now brings back a setup code when no `ADMIN_PASSWORD` is set

## 0.12.0

- **Settings page**: a new **Settings** page (admins only) changes Captain's settings from the browser, used straight away without a restart: scan interval and database mirrors, the health check after updates and rebuilds, patch age and free disk limits, BuildKit, release checks, HTTPS cookie and reverse proxy, the notification webhook, API and CI tokens (with **Generate**), and how long Activity is kept. A value set here replaces the one in `.env`, and **use .env** goes back to it. Secrets are never shown again, only whether they are set. Read-only mode, the health-check policy and single sign-on stay on the host. Every change is recorded in Activity, without its value
- **Change the password in Captain**: the sign-in password can be changed on the Settings page (the current one is needed). It is stored hashed, signs out every other browser, and replaces `ADMIN_PASSWORD` from `.env`. Forgot it: `docker exec captain node src/reset-password.js`, then restart Captain
- **Captain's own container settings**: for installs made by `install.sh`, the port, the address Captain listens on, which project folders are mounted, the stacks folder and compose editing can be changed on the Settings page. Captain shows the change to its compose file and `.env`, writes them as `install.sh` would (keeping a copy of each), and restarts itself with them, putting the copies back if it doesn't come up healthy. After a new port or address, open Captain there and press **Keep** within 3 minutes, or it goes back to the previous settings by itself, so a wrong address can't lock you out
- **First setup**: a new install opens a short guided setup after the first sign-in: your own password, which projects Captain sees, scans and updates, and how Captain is reached. **Skip setup** closes it for good; **Run setup again** on the Settings page opens it again
- The System page no longer lists the settings; it links to the Settings page

## 0.11.0

- **A patched copy that breaks the app is rolled back**: after switching to a patched copy, Captain watches the recreated containers, and if one exits, restarts or turns unhealthy before it has run for 20 seconds, it puts the original image back and recreates them with it, recorded as rolled back in Activity. Before, only a failed `docker compose up` was rolled back, so a copy that crashed right after starting stayed in place. The check picks up again if Captain restarts in the middle
- **Reverted copies stay reverted**: a patched copy that was reverted or rolled back is no longer switched in again by the automatic switch (which could happen within seconds, or after Captain restarted). Switching to it on purpose still works
- **npm patches leave out devDependencies**: in an image installed without its devDependencies, an npm library upgrade no longer installs them all
- **Patch all** waits for each switch, including its health check, before the next one, so two images of the same project no longer collide; a rollback now waits for the project to be free instead of running alongside another job
- App-only patches are refused when the image's tag has moved to a newer image than the one the containers run, instead of being built on the newer one
- **Health gate after updates and rebuilds**: new containers must also stay up for 20 seconds, so one that crashes a few seconds after starting is rolled back. With `DEPLOY_HEALTH_CHECK=false`, a container whose healthcheck is still starting no longer triggers a rollback
- **npm fixes are checked against the image's Node**: before offering an npm library fix, Captain reads the fixed version's `engines.node` from the npm registry and marks it not fixable when the image's Node can't run it, with a note naming the Node it needs (as Python fixes already are against PyPI's `requires_python`). This stops a patched copy that crashes on start, for example a library release that needs Node 22 on a Node 20 image. Scans from earlier versions are cleared, so press **Scan all** once to pick up the check

## 0.10.2

- **Stop works on restarting containers**: a container in a crash loop is `restarting` between attempts, and Captain only stopped `running` ones, so **Stop all** skipped it (and hid itself when nothing else was running) and its row offered **Start** instead of **Stop**. Docker then kept restarting it. Stop now covers restarting and paused containers on the Containers and Compose pages, the **Running** filter lists them as `docker ps` does, and a project with one in a loop shows as partly running instead of stopped

## 0.10.1

- **Dashboard links go where they say**: each container in a **Needs attention** item links to its own logs, and **Logs** opens the first one's logs instead of the container list (which hid restarting and stopped containers). The other items open their page already filtered: Patch on **Needs attention** or **Patchable**, Ports on **Conflicts**, System scrolled to **Updates**, or to **Activity** showing only failed actions

## 0.10.0

- **Dashboard**: Captain now opens on a Dashboard. The host's figures (running containers, CPU and memory with a 10-minute trend line, free disk, security score, updates) sit above a **Needs attention** list of everything that needs you, worst first, each with a link to its fix: unhealthy, restarting or crashed containers, low disk, risky settings, images with fixable critical vulnerabilities, patched images in trouble, port conflicts, failed actions and a new Captain version, then images to patch, update, scan or review. Beside it are the busiest containers, compose projects at a glance, the security score trend and recent activity
- The figures moved from the Containers header to the Dashboard, so the container list starts higher up
- On a phone, the bottom bar shows icons only so all seven pages fit

## 0.9.0

- **Captain updates itself from the System page**: Captain checks GitHub for new releases about twice a day and puts a **new** badge on the System icon when one is out. **Update** installs it without a shell: a short-lived helper container pulls the new image, recreates Captain with compose with the same settings and data, and puts the previous version back if the new one isn't healthy within 90 seconds. The page follows the update and reloads on the new version, and the result is recorded in Activity. Newer builds of the same version (from the daily rebuild) are offered too
- **Pinned versions**: when Captain runs a version tag like `0.8.3`, Update shows the one-line change to the compose file or to `CAPTAIN_VERSION` in `.env` and writes it only after you confirm, keeping a copy that is put back if the update fails. Installs that can't be updated in place (`docker run`, digests) get the commands to run instead
- **Automatic updates** (off by default): a switch on the System page updates Captain once a day at an hour you pick. It never changes files; pinned versions are only announced
- New setting `UPDATE_CHECK` (default `true`) turns off the release check; new webhook events `captain_update`, `captain_updated` and `captain_update_failed`

## 0.8.3

- **No known vulnerabilities in Captain's image**: the bundled Trivy and copa are now built from source at their release commits with the newest Go patch release and the newest `golang.org/x` libraries, so their Go security fixes arrive with each daily rebuild instead of waiting for a Trivy or copa release. The last 8 findings, all in the Trivy binary, are gone
- **Old image builds are cleaned up**: after each release or daily rebuild, untagged builds older than 14 days are deleted from GitHub's container registry. Tagged versions, and the platform images they point to, are always kept

## 0.8.2

- **Captain's own image is cleaner**: down from 54 known vulnerabilities to 8, and none of the 8 are in Captain's own packages. npm and its dependencies are no longer shipped (Captain only uses npm to install), Alpine packages are upgraded at build time, and the bundled Trivy is now 0.77.0 and copa 0.16.0. The 8 left are in the Trivy binary itself and go away with Trivy's next release
- **CI scans the image** on every pull request and on `main`, and fails on fixable high or critical findings in Captain's Alpine or Node packages (`scripts/scan-image.sh`)
- **Daily rebuild**: every day the latest release is rebuilt from its tag with fresh base packages and pushed under the same tags, so pulling `latest` (or the version tag) picks up Alpine and Node fixes between releases

## 0.8.1

- The figures in the header and in the summary panels (Vulnerabilities, Ports, System) spread evenly across the full width instead of bunching on the left, and their labels line up

## 0.8.0

- **Bigger text and a new font**: Captain now ships the Inter font (SIL Open Font License, in `web/src/assets/fonts/`) instead of falling back to whatever the system has, and text is bigger by default. The **Aa** button in the header cycles Compact, Default, Large and Larger; the choice is remembered in the browser, and icons and table columns grow with the text
- **New layout**: a narrow icon rail replaces the sidebar (widen it to show labels; it is remembered) and becomes a bar along the bottom on phones. Each page has a sticky header, and the dashboard's figures (running, CPU, memory, disk, security score) are one line in it instead of five cards
- **Containers are a table** with column headers: one line per container with its published ports (two, then `+N`), status, CPU and memory, about four times as many on a screen. Restart and logs appear on hover; everything else is in the row's **⋯** menu. Project rows keep **Compose** and **Rebuild**; **Start all** and **Stop all** moved into their **⋯** menu
- **Container drawer**: click a container to open its details beside the list: status, image, project, start on boot, CPU, memory and network use, every open and internal port, its security findings, and its **Logs**. It has its own link (`#/containers/<name>`, `#/containers/<name>/logs`)
- The Security pages are tabs at the top of the Security page instead of entries in the sidebar; their links are unchanged
- The Ports page opens the container's drawer instead of filtering the dashboard
- **Patch page** (`#/patch`, in the rail with a badge): **Needs attention** (stale patched copies, containers still on old layers, failed patches or switches, copies never switched to), **Patchable** images with how many findings each fixes, **In progress**, **Patched copies in use** with age and whether upstream has moved on, **Can't patch** with the reason, and a **History** of patches, switches and reverts. Click an image for its patch drawer (`#/patch/<image>`)
- **Patch all** is replaced by **Patch selected** on the Patch page: tick the images to patch. Images with a newer upstream build or version are marked **Update available** and left out of **Select all**
- **Config checks**: severity chips (high, medium, low, accepted) instead of cards, the daemon settings on one line, and a **Fix** link per container that opens the fix in a drawer with its own link (`#/security/config/<check>/<container>`)
- **Vulnerabilities** is a table with one line per image and a **Best fix** column (update, patch, wait for upstream, patched, scan); the severity totals are one line
- **Fix first** on the Overview links to the exact fix: the container's config fix, or the Patch page when patching is the way to fix an image
- The demo has two applied patches, one of them past its age limit, so the Patch page has something in each section
- **System page** (`#/system`, in the rail): Docker's disk use by kind with **Cleanup** and a warning when free space is below `MIN_FREE_DISK_MB`; the Docker host (version, OS, kernel, seccomp, AppArmor, rootless, storage driver, cgroup); Captain's version and those of Trivy and copa; its current settings, with secrets shown only as set or not set; and **Backup**
- **Download backup** and **Restore** in the browser: restore previews the file (its date and what it holds), offers to save the current state first and asks before replacing anything. The API is unchanged
- **Activity** (every update, rebuild, patch, compose edit and cleanup, with logs, rollback and JSON/CSV export) moved from Security → Changes to the System page, with chips to filter by kind or show only failures
- New read-only `GET /api/system/info`. Release images now carry `CAPTAIN_VERSION`, `TRIVY_VERSION` and `COPA_VERSION`
- The header's **Disk** figure links to the System page
- **Compose** projects are a table (name, status, files, last change) with **Edit** and a **⋯** menu for Start, Stop, Rebuild, Deploy and Delete; an unreachable project shows a warning icon with the reason. **New project** opens in a drawer over the list
- The compose editor's review shows **before and after side by side** on wide screens (switch to **Unified**; the choice is remembered), and **History** is a column beside the editor that can be hidden
- **Ports**: the protocol is part of the port (`53/udp`), filter chips (All, All networks, This machine only, **Conflicts**), one banner for ports wanted by more than one container, a summary line of figures, and clicking a row opens the container's drawer
- Keyboard: **Up/Down** (and Home/End) move between rows of every list, opening a drawer focuses it so screen readers read its title, and closing it returns focus to the row
- Phones: the bottom bar fits all six pages, and the current Security tab scrolls into view
- **Search** (⌘K, Ctrl+K or `/`, or the button in the header): containers by name, image, project or port number, compose projects, images and pages, with arrow keys and Enter
- **Updates** is a table like Vulnerabilities; an image's update details (what each newer build or version fixes, the command to copy, **Edit in compose**) open in a drawer with its own link (`#/security/updates/<image>`)
- **Changes** groups image scan changes by day, and **System → Activity** groups actions by day

## 0.7.0

- **Compose tab** in the sidebar: every compose project on the host (from container labels and from the new stacks folder, `COMPOSE_ROOT`), with its state, whether Captain can edit it and why not, its last change, and **Start**, **Stop**, **Rebuild**/**Deploy**, **Edit** and **Delete**; **Recent changes** lists the latest edits across projects
- **New project** creates `<COMPOSE_ROOT>/<name>/compose.yaml` (and an optional `.env`) from a small example or a starter template, only after `docker compose config` accepts it, and can deploy it straight away
- The compose editor edits a project's `.env` too (offered as a new file when there is none), checked with `docker compose config --env-file` and kept in history like the compose files
- **Delete** (stacks-folder projects only) previews the containers, the folder and its size, and optionally the volumes; it runs `docker compose down`, keeps the folder if that fails, and needs the project's name typed to confirm
- The install script creates a stacks folder by default (`/opt/stacks`, `~/stacks` when not root) and mounts it; `--compose-root DIR` or `none` changes it

## 0.6.0

- **Compose editor**: each project card has a **Compose** link that shows the project's compose files. With `COMPOSE_EDIT=true` and the project folder mounted without `:ro`, admins can edit them: **Review changes** shows a diff and runs `docker compose config` first, saving refuses a file changed on disk since it was opened, the previous text is kept (last 20 per project) for **History** and restore, and **Save and rebuild** puts the old file back if the rebuild, its health check or a later **Roll back** fails. Off by default in your own compose file, admin-only (reading included), refused in `READ_ONLY` mode
- The install script now turns everything on by default: it finds the folders of the host's compose projects (from container labels, on every run) and mounts them at the same path with the compose editor on, so Rebuild and editing work without options. `--stacks DIR` still picks folders by hand, `--stacks none` mounts none, and `--no-compose-edit` mounts them read-only. Earlier installs pick up these defaults on their next run
- **Edit in compose** under **Show fix**, and **Edit in <project>’s compose** on the Update tab, open the editor with the change already made for you to review; changes Captain can't make safely say why and point at the line
- Removed four settings that stopped doing anything when automatic updates went away: `POLICY_REQUIRE_DIGEST_PIN`, `POLICY_BLOCK_MAJOR_VERSIONS`, `POLICY_REQUIRE_APPROVAL` and `MAINTENANCE_WINDOW`. They are no longer listed in `.env.example` or reported by `/api/security/report`; `POLICY_REQUIRE_HEALTH_CHECK` stays
- Server lint moved to ESLint 10; the web app stays on ESLint 9 until `eslint-plugin-react` supports 10, and Dependabot now bumps `eslint` and `@eslint/*` together
- Docs: `docs/architecture.md`, `roadmap.md` and the 0.5.0 notes below no longer describe Update all, automatic updates, approval queues or the Deploy catalog as current features

## 0.5.0

- Refactored the server into a modular monolith: `docker.js` is a thin composition root over a shared `ctx` object and domain modules grouped under `server/src/` (`core/`, `containers/`, `deploy/`, `security/`, `patching/`, `catalog/`, `http/`); behavior and the API are unchanged
- Split the largest web components into feature folders (`components/security/`, `components/deploy/`, `components/cleanup/`, `components/containers/`, `components/layout/`) and added shared hooks (`usePolling`, `useSecurity`, `usePatchAll`, `useUpdateAll`)
- Added `docs/architecture.md` describing the server and web module layout and conventions
- Unknown `/api/...` paths now answer with a JSON 404 instead of the web page
- `COPA_BUILDKIT_ADDR` is passed through by the install script and the example compose file
- Dependencies: dockerode 5 (drops a vulnerable `uuid`), Vite 8, Express 5, React 19; `npm audit` is clean for the server and the web app
- The image build no longer copies local `node_modules` into the build, which could mix host binaries into the image
- Release notes are taken from this changelog automatically; GitHub Actions moved to their Node 24 versions, and Dependabot watches the dependencies
- Redesigned the login page with a plain split layout, larger typography, password visibility toggle, responsive mobile stacking, and a new anchor favicon
- `/healthz` checks that Docker is reachable (503 when it isn't) and reports whether the scanner is available; login attempts are kept in `/data`, so restarting no longer clears the failed-login lockout
- The dashboard polls a single `/api/overview` request per tick, `docker system df` is cached for a minute, and the security score is recorded in the background so the 60-day trend has no gaps
- **Scan all** skips images already scanned (use **Rescan** on one image to force it), scans run two at a time once the database is ready, newly used images are scanned automatically, and scan/update progress polling reads memory instead of re-listing Docker
- **Fix packages** lists every fixable package even on images with more than 500 findings and picks the fixed version from the installed series; it warns when a newer upstream image exists (with a one-click update check) or the scan is old or running, and the Update tab lists which bind mounts and volumes to back up before updating
- Config fixes that replace or edit lines say which to remove, copy only the added lines, and warn when a key may already exist
- App-library findings show a single terminal command that builds the `<tag>-patched` copy with each library at its latest version (pip, Composer, npm/yarn/pnpm, gem), or why it needs a rebuild (Go); the same patched tag is used for system and app patches so there is one patched version per image
- **Patch** keeps its result across restarts (an interrupted patch shows as failed), scans the patched copy automatically, and suggests a `docker-compose.override.yml` snippet (`pull_policy: never`); untagged local images are passed to copa as `<name>:latest` (fixing "object required" failures), custom image `TMPDIR` paths missing at build time (such as LinuxServer Plex's `/run/plex-temp`) are created in a temporary base image for the patch, and failed patches show the copa error line
- Removed the Deploy catalog panel and `GET /api/security/catalog`; **Recent actions** moved from Updates to the **Changes** page (with logs and rollback), while Updates keeps the advisory update list and starter templates
- State now lives in SQLite (`/data/captain.db` via Node's built-in `node:sqlite`): applied patches, OS/app patch records, scan results/history and action history, with legacy JSON files imported automatically on startup; backups keep the same JSON export/import format, and repeatable actions with the same key are deduped while active
- Action history loads robustly: corrupt database rows are skipped instead of dropping the history, database write failures fall back to memory, the Recent actions panel loads independently of the rest of the Updates page (with its own loading/error/retry state), keeps the last list if a refresh fails, and polls while actions are running; running rows show a spinner
- Fixed applied-patch state being cleared for compose services with an implicit `latest` tag (normalized refs now match Docker's `repo:latest` tags), and skipped pip's vendored `bom.cdx.json` SBOM during Trivy scans so upgraded app packages are no longer reported at their old versions
- **Patch** now builds both the copa system patch and the app-library upgrades into the same `<tag>-patched` copy (and patches app-only images without copa), even with **Switch automatically** off; the single patch switches once to the combined copy, and **Patch all** respects the switch option for app-only images too
- **Patch all** on the Vulnerabilities page queues patches for every scanned image with fixable system packages that isn't patched yet, one at a time, with queued/running/patched state in the image list
- **Patch** and **Patch all** have a **Switch automatically** option (on by default) that retags and recreates the containers with the patched copy as soon as the patch finishes; failures are shown and can be retried or reverted, and the switched copy's scan is logged on **Changes** against what its containers ran before
- Images replaced by a patch switch are kept under a `<tag>-original` backup tag instead of piling up as dangling/untagged images, hidden from cleanup while the switch is active; the image page shows the backup's finding count as not counted, and reverting restores and removes the backup tag
- Vulnerability lists and scores only include images used by running/restarting/paused containers, so untagged images referenced only by stopped containers are no longer counted; containers still on old layers after a patch switch are counted under the patched copy (marked *recreate pending*) rather than the original backup, and partial switches list containers to recreate manually
- The app-patch build command and switch action use the image's real deploy tag, not its `-original` backup tag, so building `<tag>-patched` works and counts after switching
- Image details show a **Retry recreate** button for containers still on old layers after a patch switch, retagging to the latest `<tag>-patched` and recreating accessible compose services, plus expandable/copyable debug details explaining blocked compose paths or standalone containers; server logs include the same patch/apply diagnostics
- Vulnerabilities list and image detail refresh automatically every 5 seconds (and on tab focus/visibility) so images changed from a terminal are picked up
- App-patch build commands label the image with the base image ID; Captain detects a newly built `<tag>-patched` app patch and retags/recreates automatically even without a browser tab open and without a prior OS patch (stale patched tags from before an update are ignored)
- Update checks now offer the floating `latest` tag as a candidate; updates are advisory only — removed **Update all**, automatic/scheduled updates, approval queue, `auto-update.json`, and compose tag rewriting/switch-to-latest actions, so images are updated through CI/CD or compose and Captain focuses on patching (registry checks, compare scans and project promote/rollback remain)
- Stale applied-patch records whose tag was pulled back upstream are cleared automatically
- Update pulls no longer skip or rebuild services that have both `image:` and `build:` (fixes MISP failing on a source `composer install`); they pull the registry image and recreate without `--build`
- Re-patch-after-update no longer hangs after a failed copa run and can re-patch multiple images in one project; stale temporary TMPDIR prep tags are not reused
- Update/patch/rebuild actions check free disk space first (`MIN_FREE_DISK_MB`, default 2048 MB) and stop with an actionable error; a copa `no space left on device` failure now says Docker storage is full instead of a raw build error
- Patch, update/rebuild, apply/recreate and cleanup failures are translated into consistent actionable messages (disk full, port conflict, permissions, registry auth, DNS/network, timeout, missing compose files, in-use resources); failed rebuild/update jobs show the summary in the log modal and update history
- **Changes** page shows a persistent **Recent actions** history (updates, rebuilds, patches, applies, reverts, rollbacks, cleanup) with status, timing, errors and job-log links; retention is configurable with `ACTION_HISTORY_MAX` (default 200) and `ACTION_HISTORY_DAYS` (default 90)
- Hardened image/tag handling: long tags truncate safely before `-patched`, malformed refs are refused, registry-port/implicit-latest refs normalize correctly, digest-only refs don't offer an unretaggable app-patch build, and server/web share the same patched-tag naming rules
- Accessibility/web polish: skip-to-content link, visible keyboard focus styles, accessible names for icon/switch controls, `aria-modal` dialogs, responsive wrapping in panel headers, live status/error announcements; added `docs/troubleshooting.md` linked from README
- Safe CD health gate: after update/rebuild Captain remembers the previous image tags, waits for containers/healthchecks (`DEPLOY_HEALTH_TIMEOUT_SEC`, default 90s), records the deployed image IDs, and automatically restores previous tags and recreates the project when health fails (`DEPLOY_HEALTH_CHECK=false` disables)
- Latest deployment records (`/data/deploys.json`) keep previous/current image tags and digests; Recent actions shows **Rollback** for the latest healthy update/rebuild, restoring previous tags and recreating the project (POST `/api/projects/:name/rollback`)
- Project locks prevent overlapping update/rebuild/apply/revert/rollback actions on the same compose project; optional `NOTIFY_WEBHOOK_URL` receives JSON POST events for failed action jobs, automatic rollbacks and healthy deploys
- Optional one-service-at-a-time rollout (`ROLLOUT_ONE_BY_ONE=true`): orders compose services by `depends_on`, pulls once, then recreates each with `--wait --no-deps` and rolls back if a service rollout fails
- Deployment history records digest/config changes and scan finding totals before/after; Recent actions shows ref digest transitions and finding deltas
- Added reusable GitHub Actions CI template (`docs/ci-template.yml`) and CI/CD guide (`docs/ci-cd.md`) covering build/test/Trivy/SBOM/optional Cosign signing and immutable digest publishing
- Private registry support: opt-in `DOCKER_CONFIG=/auth` path is passed to compose/copa child processes (mount a read-only Docker config); all other Captain env secrets remain hidden from jobs
- Patch-expiry policy: applied patches are flagged as `patch stale` / `patch older than Nd` when upstream has a newer build/version or when older than `PATCH_MAX_AGE_DAYS` (default 30, 0 disables), prompting update/re-patch or revert
- App package section shows a copyable **CI patch workflow** (`Dockerfile.patch` + workflow pointer) alongside the local patch command so app fixes can be built/scanned/published as an immutable CI image
- `POLICY_REQUIRE_HEALTH_CHECK=true` keeps the health gate on even when `DEPLOY_HEALTH_CHECK=false`
- Audit log export and policy/report API: JSON/CSV audit exports (`/api/security/audit`, `/api/security/audit.csv`) with Updates page export links, plus `/api/security/report` summarizing policies, latest deploys and action counts
- Backup/restore of Captain state: versioned allow-listed JSON export (`GET /api/system/backup`) and atomic restore (`POST /api/system/restore`, restart required) with host-volume migration guide in `docs/backup.md`
- Optional inbound CI webhook (`POST /api/webhooks/ci` with `CAPTAIN_WEBHOOK_TOKEN`) to trigger update checks, or a pull-and-recreate of one project, from CI; timing-safe token check and read-only/disabled safeguards
- Granular API bearer-token roles: `CAPTAIN_VIEWER_TOKEN` (read-only), `CAPTAIN_OPERATOR_TOKEN` (actions, restore blocked), `CAPTAIN_ADMIN_TOKEN` (all); timing-safe matching, `/api/me` returns role
- Project environment labels via `CAPTAIN_ENVIRONMENTS` (e.g. `prod:shop,api;staging:dev-shop`)
- SSO via trusted reverse-proxy/OIDC-proxy header (`CAPTAIN_SSO_HEADER`, `CAPTAIN_SSO_TRUST_PROXY=true`, `TRUST_PROXY`, `CAPTAIN_SSO_ROLE`) with viewer/operator/admin enforcement and `/api/me` user/role reporting
- Environment-aware promotion: healthy `staging` projects can be promoted to another environment (`POST /api/projects/:name/promote`, API only), running the target through normal update, health gate and rollback with a `promote` action record
- Added starter compose templates under `docs/templates/` (web app + Postgres, Postgres, Uptime Kuma) with localhost bindings, healthchecks, pinned tags, named volumes and bounded logging
- Added in-app **Starter templates** gallery on the Updates page (`GET /api/templates`) with copyable compose templates and safe defaults
- Patched copies (system and app-patched) can be switched in one click: Captain retags the copy onto the tags the containers use and force-recreates those services, records the previous image per tag in `/data/applied-patches.json`, reverts automatically if recreating fails, and has a **Revert to original image** button
- Modals and the log drawer trap keyboard focus and restore it on close; error banners are announced to screen readers
- CI runs ESLint for the server and web app and the web unit tests (`node --test`)

## 0.4.0

- Security fixes for config findings: **Show fix** gives the exact compose change for that service (lines to remove and add, ready to copy) or the `docker run` flags, with notes on when the setting is really needed. Port ranges stay one line, memory limits are sized from current use, healthchecks fit well-known images, and the Docker socket gets a read-only proxy instead
- **Since your last review**: config findings that appeared or were fixed since you last pressed **Mark as reviewed**
- **Check for updates**: for each image in use, whether its tag has a newer build and which newer patch, minor and major versions exist, read anonymously from Docker Hub, GHCR, lscr.io, Quay and other public registries; local builds are marked *built here*
- **Scan to compare**: scans a newer build or version from its registry, without pulling it, and shows what it fixes, what remains and what it brings
- **Update** a compose project to the newer build through Rebuild; afterwards its new images are scanned (if the old ones were) and the list shows what was fixed and what is new since the previous scan
- **Packages to upgrade** per image, with the version that fixes each package, the base system and an end-of-life warning, plus the Dockerfile upgrade line for images you build
- New sidebar navigation: Containers, Ports and the Security pages (Config checks, Vulnerabilities, Updates, Changes) with counts for open findings, updates and changes. It folds into a menu on phones
- Every page has its own address (`#/security/updates`, an image's page, …), so the browser's back button, bookmarks and shared links work
- Each image opens on its own page with Findings, Packages to upgrade and Update
- **Update all**: pulls newer builds and recreates every compose project that has one, one at a time, with progress and a log per project
- **Automatic updates**, opt-in per project: on a schedule (every 6 or 12 hours, daily or weekly) Captain checks the registries and updates the projects you switched on to newer builds of the same tag. New versions are never applied automatically; nothing runs in read-only mode
- **Security score**: Security → Overview scores the setup out of 100 (grade A to F) from container settings, vulnerabilities, updates and coverage, and the Docker daemon, with the change since last week, a 60-day trend, a **Fix first** list of what costs the most points and a breakdown of every point lost. The grade also shows in the sidebar and on the dashboard
- Images on the Vulnerabilities page show how reachable their containers are (open to the network, host network, this host only) and are sorted **Fix first** by default: fixable critical and high findings, weighed by that reachability. Sorting by findings or name is still there
- Findings are marked **System** (base image packages) or **App** (libraries inside a program) with a Kind filter; the image's **Packages to upgrade** tab is now **Fix packages**, with system packages and app libraries apart and the file each library was found in
- **Patch**: upgrades an image's outdated system packages with copa (bundled, about 30 MB) into a `<tag>-patched` copy, then scans it and shows what was fixed. Needs Docker's containerd image store or a BuildKit address in `COPA_BUILDKIT_ADDR`; disabled in read-only mode
- Rebuild's pull step skips images that exist only on this host (`--ignore-pull-failures`), such as a patched copy
- Fix: outgoing connections to far-away registries no longer time out where the container has no IPv6 route

## 0.3.0

- One-line install: `curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh` checks Docker and Compose, writes a compose file and `.env` with a generated password, starts Captain, waits until it answers and prints the address and password. Run it again to upgrade or to change `--port`, `--bind`, `--version`, `--read-only` or `--stacks`; the password and other settings are kept
- Uninstall script: removes Captain's container, network, image and install folder, and asks before deleting its data volume (`--yes`, `--purge` for no questions). It never deletes a folder the install script didn't create and refuses a `captain` container that isn't Captain
- CI lints both scripts with shellcheck

## 0.2.0

- Cleanup: stopped containers are only pre-selected when they're 7+ days old, part of a compose project and hold less than 50 MB of their own data; ones started by hand or holding data are shown but left unticked, with a "212 MB not in a volume" warning, and the confirmation names them
- Cleanup: new **Unused images** section for tagged images no container uses (previously only dangling images were offered, often a small part of the reclaimable space); never pre-selected, removed tag by tag and never forced
- Cleanup: containers and volumes are grouped by compose project with a tick box per group; anonymous volumes have their own group and a "Select all anonymous" shortcut; volumes are sorted biggest first with their age
- Cleanup: the result shows the space freed per type and lists anything that couldn't be removed
- The cleanup API accepts `unusedImages` (image IDs) and the preview returns `unusedImages`, per-container `preselect`, `hasData`, `recreatable` and `volumes`, and each volume's `project` and `createdAt`
- Ports: each container shows **Open** ports (published on the host, clickable, a lock when open only to the Docker host) and **Internal** ports (what it listens on inside Docker, including ones that aren't published) as two labelled groups; ranges are collapsed (`25500–25600`) and UDP is marked. Previously ports were appended to the image line, often cut off, and unpublished ports weren't shown at all
- Ports tab: every open port in one table, sorted by port, with its internal port, the protocol and where it's reachable from, plus an **Internal only** section; flags a port wanted by two containers, says when a searched port is free, and lists host-network containers
- Search on the Containers tab matches open and internal port numbers (`8080`, `53/udp`)
- Stopped containers show the ports they will publish when started
- The API now returns open ports as objects (`host`, `hostEnd`, `container`, `containerEnd`, `proto`, `bind`), internal ports (`port`, `portEnd`, `proto`, `published`) and a `hostNetwork` flag
- Security: actions are refused when they come from another site or another app on the same host (checked with `Sec-Fetch-Site` and `Origin`), and pages can't be framed
- Security: an undecodable cookie set by another app on the same host no longer makes every request fail
- Security: changing `ADMIN_PASSWORD` signs out existing sessions
- Security: new `TRUST_PROXY` setting, so behind a reverse proxy failed logins are counted per client instead of locking everyone out; old failed-login records are pruned
- Security: container, network and volume names are validated before they reach the Docker API
- Captain recognises its own container even with a custom `hostname:` or `network_mode: host`, and stopping it by name is refused too
- Rebuild results are kept in `/data` across restarts; a rebuild cut short by a restart shows as interrupted
- Cleanup preview no longer fails when a container disappears while it loads
- Reproducible builds: the image and CI install from lockfiles with `npm ci`
- Theme toggle (system, light, dark) in the top bar and on the login screen; the choice is remembered
- Reframed as a container-security tool: new tagline, README and social preview now lead with security checks and the vulnerability scan
- Security tab: configuration checks for every container and the Docker daemon, with fix hints and an ignore label for accepted risks
- Image vulnerability scanning with Trivy (results persisted in `/data`), CVE list with severity and fixable-only filters
- Risk badge on dashboard rows for containers with high or medium findings
- Rebuild a compose project from the UI (`docker compose up -d --build`) with live output and an optional "pull newer images first"
- Build-time fix: faster multi-arch image builds

## 0.1.0

First public release.

- Container list grouped by compose project with live CPU, memory and network
- Start, stop and restart, plus project-level Up and Down
- Per-container auto-start (restart policy) switch
- Cleanup with preview and per-item selection: stopped containers, dangling images, build cache, networks, volumes
- Log viewer, search and filter, light and dark themes
- Password login with rate limiting, `READ_ONLY` and `DEMO` modes
- Multi-arch image (amd64, arm64)
