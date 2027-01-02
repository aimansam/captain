# Compose projects

The **Compose** tab lists every compose project on the host: the ones Captain finds from container labels (wherever their folder is) and the ones in its stacks folder (`COMPOSE_ROOT`), including projects never started. Each row shows whether it is running, its folder and files, and its last change, with **Edit** (or **View** when Captain can't edit it; the tooltip says why) and a **⋯** menu for **Start**, **Stop**, **Rebuild** or **Deploy** and **Delete**. A warning icon marks a project whose folder Captain can't reach, with the reason. **New project** opens in a drawer over the list. Below it, **Recent changes** lists the latest edits across projects.

- [Turning it on](#turning-it-on)
- [Creating and editing](#creating-and-editing)
- [Rebuild](#rebuild)
- [Missing compose files and Adopt](#missing-compose-files-and-adopt)
- [Delete](#delete)
- [Who can do what](#who-can-do-what)

![Compose projects](compose.png)

## Turning it on

The install script does this for you: it mounts every project folder it finds, writable and at the same path, creates a stacks folder and sets `COMPOSE_EDIT=true` (`--no-compose-edit` mounts the folders read-only, `--compose-root none` drops the stacks folder). See [Which folders Captain mounts](install.md#which-folders-captain-mounts).

Captain sees only the folders mounted into it. Viewing and **Rebuild** need only a read-only mount; editing, creating and deleting are off until you turn them on. For a hand-made install, see [Mounting project folders by hand](install.md#mounting-project-folders-by-hand). In short:

```yaml
services:
  captain:
    environment:
      COMPOSE_EDIT: "true"
      COMPOSE_ROOT: /opt/stacks          # where new projects go
    volumes:
      - /srv/stacks:/srv/stacks          # same path inside and outside; add :ro to only view and rebuild
      - /opt/stacks:/opt/stacks          # the stacks folder, same path
```

## Creating and editing

![Compose editor](compose-editor.png)

- **New project** asks for a name and a compose file (a small example or one of the starter templates, which are also listed under the projects: **Use** starts a project from one, **View** shows its file to read or copy) plus an optional `.env`, and creates `<COMPOSE_ROOT>/<name>/compose.yaml`. Nothing is written until `docker compose config` accepts it: the files go to a hidden folder first and are moved into place only when valid. **Create and deploy** runs `docker compose up -d` right away, with its output.
- **Editing**: a project's files open in the editor (the **Compose** link on a project card opens it too), with its `.env` in a tab of its own (offered as a new file when there is none). **Review changes** shows a line diff (before and after side by side on wide screens, or unified) and runs `docker compose config` on the new text (a `.env` is checked by passing it with `--env-file`; the file itself is never touched for this). Errors point at the line and **Go to line** jumps there. Saving refuses a file that changed on disk since you opened it, files over 256 KB, and files that are mounted read-only. **History** sits beside the editor and can be hidden for more room.
- **Every save is undoable.** Captain keeps the text from before each save (the last 20 per project, in `/data/captain.db`; not included in backups, since compose files and `.env` can hold passwords), and **History** lets you review and restore any of them. Creating, saving, restoring and deleting are listed under **System → Activity**.
- **Save and rebuild** saves, then rebuilds the project with the health gate on. If the rebuild or health check fails, or you press **Roll back** later, the previous file is put back too, unless you edited it again in the meantime.
- **Fixes come ready-made.** **Edit in compose** in a config check's **Fix**, and **Edit in <project>’s compose** on the Update tab, open the editor with the change already applied for you to review. When a change can't be made safely (a key written on one line, an image set through a variable), Captain says why and which line to edit by hand.
- If the folder is a git repository, Captain says so: commit the change there too.
- Files are rewritten in place, so their owner and permissions stay the same. Line endings are kept.

## Rebuild

![Rebuild](rebuild.png)

Captain reads each project's location from its compose labels and shows a **Rebuild** button only when the files are reachable. One click runs `docker compose up -d --build` with live output, optionally pulling newer images first. Containers whose image or settings changed are recreated; volumes are kept.

- It runs `docker compose -p <project> up -d --build`. With pull, it runs `pull --ignore-pull-failures` then `up -d` without `--build`, so services with both `image:` and `build:` (like MISP) use the pulled registry image instead of rebuilding source; images that exist only on this host are skipped. Captain's own secrets are kept out of the process environment.
- A build whose context is outside the project folder needs that folder mounted too; the install script mounts it, and a failed rebuild names the missing path.
- After a rebuild the health gate (`DEPLOY_HEALTH_CHECK`) waits for the new containers and puts the previous images back if they don't stay up. `ROLLOUT_ONE_BY_ONE=true` recreates a multi-service project one service at a time, in `depends_on` order.
- Switching to a patched copy and reverting only need the files readable: they retag the image and run compose `up -d --force-recreate` for the affected services, never writing your compose files.
- Captain can't rebuild its own project (it would stop itself). Run `docker compose up -d --build` on the host for that.
- Rebuild runs the build steps in your compose files, so only mount folders you trust. It's disabled in `READ_ONLY` mode, and refused below `MIN_FREE_DISK_MB` of free disk.
- The image includes the Docker CLI, Compose and Buildx for this feature, which makes it larger than a bare Node image.

## Missing compose files and Adopt

A project whose compose files Captain can't read says why, in its row:

- **On the host, not mounted in Captain**: the files are there, Captain just doesn't see that folder. **How to mount** shows the line to add, or for `install.sh` installs, how to have it found.
- **Compose files gone: moved or deleted**.

To tell the two apart, Captain asks Docker: it creates a container from its own image that mounts the file read-only, which Docker refuses for a path that doesn't exist on the host, and removes it at once without starting it. Results are kept for 5 minutes. In `READ_ONLY` mode it doesn't ask, and the row says **Captain can't see this folder**.

**Adopt into Compose**: a project whose compose files are gone (so Captain can't rebuild, patch or recreate it) gets an **Adopt** button. A project whose files are still on the host isn't offered for adopting: mount its folder instead.

- Captain reads its containers and writes a `compose.yaml` from what they run: the image, command, environment, ports, volumes, networks, restart policy, limits, healthcheck and labels, leaving out what the image already sets.
- Volumes and networks keep their names, so the data stays, and the environment values go in a private `.env` (readable only by its owner) instead of the compose file.
- Notes point out what needs a look, such as an image built from source that isn't there any more (kept with `pull_policy: never`).
- You review and can edit both files; nothing is written until `docker compose config` accepts them. **Adopt** puts them in `<COMPOSE_ROOT>/<project>`; **Adopt and deploy** then runs `docker compose up -d`, which takes over the containers under the same project name and recreates any whose settings differ (a short restart). From then on it's a project like any other.
- Captain's own project can't be adopted.

## Delete

**Delete** is only offered for projects in the stacks folder. It shows what goes first: the containers (`docker compose down`), the folder with its size (including data kept in it, such as `./data` bind mounts) and, only if you tick it, the project's volumes. You type the project's name to confirm. If `down` fails, the folder is kept. Folders that are links to somewhere else, and Captain's own project, are refused.

**Start all** and **Stop all** in a project's **⋯** menu on the Containers page only start or stop containers; nothing is removed.

## Who can do what

Only admins can open the Compose tab or view and edit compose files (session login, admin token or SSO admin role), since they can hold passwords. Everything that writes is refused in `READ_ONLY` mode, and Captain can't rebuild or delete its own project.
