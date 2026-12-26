# Contributing

Thanks for helping! Bug reports, ideas and pull requests are all welcome. Questions and ideas go in [Discussions](https://github.com/aimansam/captain/discussions), bugs in [Issues](https://github.com/aimansam/captain/issues). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Setup

You need Node 22. Docker is optional: the demo backend serves fake data.

```bash
cd server && npm install
DEMO=true ADMIN_PASSWORD=demo npm start     # http://localhost:8787, no Docker needed
cd web && npm install && npm run dev        # separate terminal, hot reload on :5173
```

Before opening a pull request, run what CI runs:

```bash
cd server && npm test && npm run lint
cd web && npm test && npm run lint && npm run build
docker build -t captain:dev .                # optional, CI does it too
```

## Project layout

Captain is a modular monolith. The server is grouped by domain under `server/src/` (`core/`,
`containers/`, `deploy/`, `security/`, `patching/`, `catalog/`, `http/`) with `docker.js` as the
composition root and a shared `ctx` object. The web app is grouped by feature under
`web/src/components/` (`layout/`, `containers/`, `security/`, `deploy/`, `cleanup/`) with shared
hooks in `web/src/hooks/`. See [docs/architecture.md](docs/architecture.md) for the full tree and
conventions.

## Guidelines

- Keep it small and dependency-light. Prefer a few lines over a new package.
- Anything destructive (removing containers, volumes, images) must be explicit, previewed and refused when it would hit something in use. Anything that changes state must be blocked in `READ_ONLY` mode, and anything that replaces an image (patch switch, retag) records what it replaced so it can be reverted.
- Add a test for new API behaviour. The demo backend (`server/src/demo.js`) mirrors the real backend in `server/src/docker.js`; keep them in sync, and keep shared logic in a pure module (`security/score.js`, `patching/patch.js`, `security/remedy.js`, …) so both use it. Domain modules get their shared state through `ctx`.
- Tools bundled in the image (Trivy, copa) are pinned by version and sha256 in the `Dockerfile`. Update both when bumping one.
- Match the surrounding style. There's no formatter to run; `npm run lint` (ESLint) catches bugs.
- UI changes: regenerate the screenshots with `scripts/screenshots.py` (see its header) when they change what the README or docs show. Update the docs page for the area you changed (see the index in the README).

## Pull requests

Describe what changed and why, and include a screenshot for UI changes. Small, focused PRs are reviewed fastest. Add a line under `## Unreleased` in `CHANGELOG.md` for anything a user would notice.

## Releases

Maintainers: rename `## Unreleased` in `CHANGELOG.md` to the version, commit it to `main`, and push a `vX.Y.Z` tag. The release workflow builds and pushes the multi-arch image to `ghcr.io/aimansam/captain` and publishes the GitHub release with that CHANGELOG section as its notes.
