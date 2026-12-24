# UI redesign plan

Status: all six rollout steps are built. Not built from the plan: header search (`⌘K`), Security → Changes as a timeline grouped by day, and moving each Updates row's command into a drawer.

## Why

The current layout makes people scroll for basic answers:

- A container row is about 250px tall because open and internal ports stack, so a 1080p screen shows three containers.
- Numbers have no column headers: `5.7%`, `814.7 MB`, `↓1.0 MB ↑533 KB` and the green toggle need a hover to read.
- Five stat cards take about 400px before any content, and the fifth wraps onto a row of its own.
- The sidebar is about 16% of the width, and Security nests five pages inside it.
- Actions differ between places: group actions are labelled buttons (and `Up` looks disabled), container actions are bare icons.
- Fixes are walls of text: why, how, diff, command and "accept the risk" all open at once.
- Patching is hidden in the third tab of an image's page (Security → Vulnerabilities → image → Fix packages). There is no place to see every patchable image, every patched copy in use, or which patches have gone stale.

## Principles

1. **Lists are tables.** Column headers, rows about 48px tall, sticky header, the same look on every page.
2. **Details open in a drawer, not a new page.** The list stays visible, so you can go through rows one after another.
3. **One action menu per row.** The `⋯` menu holds every action; the one or two most used also appear when hovering the row.
4. **Summary in one line.** Stats are a strip of clickable items in the page header, not cards.
5. **Progressive disclosure.** Show the verdict first ("Fixes 6, 5 remain"); the explanation, diff and commands come one click later.
6. **Nothing changes in behaviour.** Same API, same safety rules (preview, typed confirm, read-only, admin-only); only where things are shown moves. The Patch page needed no new endpoint: `GET /api/security/images` already carries each image's patch plan, last result, applied state, expiry and upstream flags.

## App shell

```
┌────┬───────────────────────────────────────────────────────────────┐
│ ⚓ │ Containers      15/19 running · CPU 4.4% · Mem 4.4/32 GB ·      │
│    │                 Disk 28 GB · Security D 52          [⌘K] [☾] [⎋]│
│ ▣  ├───────────────────────────────────────────────────────────────┤
│ ▤  │                                                               │
│ ⏚  │                       page content                            │
│ 🛡 │                                                               │
│ 🩹 │                                                               │
│ ⚙  │                                                               │
└────┴───────────────────────────────────────────────────────────────┘
```

- **Icon rail**, 56px wide, with labels on hover. A toggle expands it to 200px with labels; the choice is kept in `localStorage`.
- **Navigation:** Containers · Compose · Ports · Security · Patch · System. Badges stay on the icons (grade on Security, patchable count on Patch).
- **Header:** page title on the left, the page's stats strip, then search (`⌘K` / `/`), theme and log out. The Docker version and the demo badge move into the System page and a tooltip on the logo.
- **Drawer:** one shared component, 480px from the right (full screen on mobile), with tabs, `Esc` to close and its own hash route so back/forward and links work.
- **Mobile:** the rail becomes a bottom tab bar; table rows become two-line cards.

## Pages

### 1. Containers (`#/`)

```
 [Search name, image, project or port  ] [Running|Stopped|All]   [Cleanup]
 ────────────────────────────────────────────────────────────────────────
    NAME / IMAGE                PORTS              UPTIME  CPU    MEM
 ▾ media  4/4 running                          Compose  Rebuild  ⋯
  ● jellyfin      ⚠ Medium     8096↗ 1900/udp +1   11d    5.7%  815 MB  ⋯
    jellyfin/jellyfin:10.9
  ● qbittorrent   ⚠ Medium     6881↗ 8080↗ +1       5d    4.1%  392 MB  ⋯
  ● radarr                    🔒7878↗               9d    0.7%  216 MB  ⋯
 ▾ shop  5/5 running …
```

- Stats move to the header strip; each item links somewhere (Security → Security, Disk → System).
- Rows show **published ports only**, formatted as `6881/udp`, with `+N` when there are more. Internal ports, network I/O and autostart move to the drawer.
- CPU and memory get headers and keep their small bar under the number.
- The project row keeps `Compose` and `Rebuild`; `Up`, `Down`, `Delete` move into its `⋯` menu. Start and stop no longer look disabled: an action that can't run is hidden from the menu.
- Hovering a container row shows restart and logs; everything else is in `⋯`.
- Clicking a row opens the **container drawer**:
  - **Overview:** image, status, uptime, restart policy, autostart (labelled), networks, mounts, every port (open and internal), network I/O.
  - **Logs:** today's logs drawer, inside the tab.
  - **Security:** its image's findings summary and its config-check findings, each linking to the fix.
  - **Compose:** project, service and file, with **Edit in compose**.
- Target: 12 to 14 containers on a 1080p screen.

### 2. Compose (`#/compose`)

- The project list becomes a table: Name · Status · Files · Last change · Actions. "Not reachable" is a column icon with the reason in a tooltip, not a second line.
- **New project** opens in the drawer (template picker, compose and `.env` editors, Check, Create, Create and deploy), so the list stays visible.
- **Editor** (`#/projects/<name>/compose`) stays a full page, but the review becomes a side-by-side diff on wide screens, and History moves to a collapsible right column.
- Delete keeps its preview and typed confirmation, in a modal.

### 3. Ports (`#/ports`)

Already a table; tighten it:

- Rows at 44px; merge Protocol into the port (`6881/udp`).
- Port conflicts ("wanted by more than one container") become one banner at the top that filters to the conflicting rows, instead of a yellow line inside each row.
- Filter chips: All · All networks · This machine only · Conflicts.
- Clicking a row opens the container drawer on its Overview tab.

### 4. Security (`#/security/...`)

The five sidebar entries become **tabs at the top of one page**: Overview · Config checks · Vulnerabilities · Updates · Changes. Routes stay the same, so existing links keep working.

**Overview**

- Score ring, grade, trend and the "4 images not scanned" note in one compact band, about 160px tall.
- **Fix first** stays a ranked list, but each row's `Fix →` opens the fix in the drawer instead of moving to another page. Image rows go to that image in the **Patch** page when patching is the best fix, and to its Update tab when a newer build fixes more.
- "Where the points go" stays, collapsed by default.

**Config checks**

- The four severity cards become filter chips: `High 2 · Medium 5 · Low 29 · Accepted 2`.
- Docker daemon becomes one line of chips under the header.
- Findings become rows: severity · check · containers · `Fix`. The drawer holds "why it matters", the fix text, the diff, **Edit in compose**, copy commands and "accept the risk".

**Vulnerabilities**

- The image list becomes a table: Image · Used by · C/H/M/L · Fixable · Exposure · **Best fix**. Best fix is one of `Update available`, `Patchable`, `Patched (12 d)`, `No fix yet`.
- The image page keeps its tabs (Findings · Packages · Update), but the **Patch** box moves to the Patch page. The Packages tab shows the package list and an **Open in Patch** button.

**Updates** and **Changes**

- The same table style. Each update row shows "Fixes N · M remain" and the copyable command in the drawer, not inline.
- Changes becomes a timeline grouped by day.

### 5. Patch (`#/patch`) — new

One place for everything about patching images: what can be patched, what is being patched, what has been patched, and what needs attention.

```
 Patch     9 patchable · 87 fixable (3 critical, 21 high) · 4 copies in use · 1 stale
 ────────────────────────────────────────────────────────────────────────────
 [Needs attention 1] [Patchable 9] [In progress 1] [Patched 4] [Can't patch 5]

 Needs attention
  ⚠ sonarr:4-patched    newer upstream build since you patched   [Update] [Re-patch] [Revert]

 Patchable                                    ☑ switch automatically   [Patch selected (3)]
 ☐  IMAGE               USED BY        SYSTEM   APP   BEST FIX              
 ☑  node:18             shop-web         11      2    Patch (fixes 13)     ⋯
 ☑  linuxserver/sonarr  sonarr            4      –    Patch (fixes 4)      ⋯
 ☐  nginx:1.27-alpine   nginx-proxy       5      –    Update to 1.29 (6)   ⋯

 In progress
  ⟳ acme/shop-api:2.4.1   scanning the patched copy…   log

 Patched copies in use
    ORIGINAL            PATCHED COPY                    APPLIED TO     AGE   FIXED
    jellyfin:10.9       jellyfin:10.9-patched           jellyfin       12 d    7    ⋯
    pihole:2024.07      pihole:2024.07-patched          pihole         31 d ⚠  9    ⋯
```

Sections, also filters on the chip row:

- **Needs attention.** Patched copies with a newer upstream build, patches older than `PATCH_MAX_AGE_DAYS`, switches that left containers on the old layers (with **Retry recreate**), and failed patch jobs. Each has its actions inline: Update, Re-patch, Revert.
- **Patchable.** Every scanned image with fixable system (copa) or app findings. Columns: image, used by, fixable system and app findings, and **best fix**. Best fix compares the patch with the update scan when there is one; when a newer build fixes as many or more, it recommends updating (the roadmap's "prefer upstream fixes" rule). Checkboxes and **Patch selected** queue the jobs, using the same API as today (one image at a time, or `all`). The "switch automatically" toggle sits next to the button. A disk-space preflight line shows the space needed against `MIN_FREE_DISK_MB`.
- **In progress.** Queued, patching, app build, scanning and switching, with spinners and log links. Live, like today's job polling.
- **Patched copies in use.** Original, patched tag, the containers it is applied to, age, findings fixed, and status (fresh, upstream newer, stale). The `⋯` menu has Re-patch, Revert and Open image.
- **Can't patch.** Images copa can't patch and why (no package manager, distroless, end-of-life OS, copa not available), with the alternative: update, or the app-patch `Dockerfile.patch` plus CI snippet.
- **History.** Patch, switch and revert entries from the action log, filtered.

**Patch drawer** (`#/patch/<imageId>`):

- **Plan:** every package with its installed and fixed version, split into system and app; what will be built (`<tag>-patched`); disk needed.
- **Options:** system, app or both; switch automatically.
- **Result:** fixes N (critical and high called out), M remain, K new; the patched copy's scan.
- **Use it:** today's `UsePatched` instructions (compose override snippet or retag and recreate), **Switch to patched copy**, **Revert**.
- **Debug details** as today.

Rules that carry over unchanged:

- Read-only mode shows the page with every action disabled and the reason.
- Patch, switch and revert keep their preflight, backups, locks, action-log entries and job logs.
- Nothing is patched or switched without a click; there is no "patch everything on a schedule".

Backend work:

- None for reading: `GET /api/security/images` already returns, per image, the patch plan summary, the latest patch result, the applied state (`patchState`: source, age, expired, upstream newer), pending recreates and the not-patchable reason. The page sorts them with the pure `web/src/patching.js`.
- `demo.js` seeds two applied patches (one fresh, one past `PATCH_MAX_AGE_DAYS`) so every section has data.
- No new write endpoints: patching, applying and reverting use `/security/patch`, `/security/apply` and `/security/revert`.

### 6. System (`#/system`) — new home for host things

- **Disk:** images, volumes, containers, build cache, with **Cleanup** (the current preview modal, unchanged).
- **Docker:** version, daemon settings (the chips from Config checks), Captain version, update check.
- **Activity:** Recent actions (rebuilds, deploys, patches, compose edits) with filters and export (the audit JSON/CSV links move here from Updates).
- **Backup:** export and restore of Captain's state.

As built: a read-only `GET /api/system/info` (pure `core/system-info.js`, real and demo) gives Docker, disk, free space, Captain's, Trivy's and copa's versions and an allow-list of settings (secrets only as set or not set). Captain's version comes from the release build (`CAPTAIN_VERSION`). There is no automatic update check, since it would contact GitHub from the host; the page links to the releases instead. The daemon chips stay on Config checks as well. Activity moved here from Security → Changes. Restore shows what the chosen file holds before anything is replaced.

### 7. Login

Unchanged, apart from using the new tokens (colours, spacing).

## Shared building blocks

| Component | Replaces | Used by |
|---|---|---|
| `DataTable` (headers, sticky, row hover actions, `⋯` menu, empty/loading/error states) | ad-hoc row markup | every list |
| `Drawer` with tabs and hash route | `LogsDrawer`, inline expanders | containers, config checks, compose new, patch |
| `StatStrip` | stat cards | page headers |
| `FilterChips` | segmented controls and severity cards | containers, ports, config checks, patch |
| `RowMenu` | icon buttons, project action buttons | every row |

Tokens: one spacing scale (4/8/12/16/24), row heights (44 dense, 52 default), and the existing severity colours kept as they are so screenshots and badges stay recognisable.

## Rollout

Each step is its own pull request, keeps every test passing, updates the screenshots (`scripts/screenshots.py`) and adds a CHANGELOG line.

1. **Shell:** icon rail, header with stats strip, `Drawer`, `DataTable`, `RowMenu`, `FilterChips`; Security sub-pages become tabs. Pages keep their content.
2. **Containers:** table rows and the container drawer.
3. **Security:** config checks and Fix first in the drawer; Vulnerabilities table with Best fix.
4. **Patch:** the Patch page and drawer (built from the existing image list); the image page links to it with **Patch**.
5. **System:** disk and cleanup, Docker, activity, backup.
6. **Compose and Ports polish**, mobile pass, accessibility pass (focus order in the drawer, keyboard row navigation).
