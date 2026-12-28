# Security policy

Captain talks to the Docker socket, so a flaw in it can mean control of the host. Reports are taken seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting: **Security → Report a vulnerability** on this repository. Include steps to reproduce and the version you tested. You should get a reply within a few days.

## Hardening checklist for users

- Pick a long, unique password (on the first visit, with the setup code from Captain's log, or as `ADMIN_PASSWORD`). Keep Captain's log private until it is set: the setup code in it claims an unset Captain.
- Don't share that password: add a user for each person (Settings → Users), as a viewer or operator unless they need to be an admin.
- Don't publish the port to the internet. Use a VPN, or a reverse proxy or tunnel with its own authentication.
- Set `SECURE_COOKIE=true` behind HTTPS, and `TRUST_PROXY` behind a reverse proxy so failed logins are limited per client.
- Use `READ_ONLY=true` when you only need to view.

## Supported versions

Only the latest release receives fixes. Its image is rebuilt every day with current Alpine and Node packages and pushed under the same tags, so pull it again (`docker compose pull && docker compose up -d`) to pick them up. Every build is scanned with Trivy, and fixable high or critical findings in Captain's own packages fail CI.
