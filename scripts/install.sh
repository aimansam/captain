#!/bin/sh
# Install or upgrade Captain (https://github.com/aimansam/captain) with Docker Compose.
#
#   curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh -s -- --port 9000
#
# Run it again to upgrade: the settings in .env are kept. On the first visit Captain asks for the
# setup code this script prints, and you pick your password there.
# Everything runs inside main(), so a download cut short runs nothing.
set -eu

IMAGE=ghcr.io/aimansam/captain
NAME=captain
MARKER=.captain-install
RAW=https://raw.githubusercontent.com/aimansam/captain/main/scripts

usage() {
  cat <<'EOF'
Install or upgrade Captain, a security dashboard for Docker.

Usage: install.sh [options]
  (piped:  curl -fsSL .../install.sh | sh -s -- [options])

Options:
  --dir DIR         Where to keep docker-compose.yml and .env
                    (default: /opt/captain as root, ~/captain otherwise)
  --port PORT       Port to serve Captain on (default: 8787)
  --bind ADDRESS    Only listen on this address, e.g. 127.0.0.1 for this machine only
                    (default: all addresses). Use --bind all to go back to the default.
  --password PASS   Sign-in password, 8+ characters (default: none, you pick it on
                    the first visit with the setup code this script prints)
  --version TAG     Image tag to run, e.g. 0.2.0 (default: latest)
  --read-only       View-only dashboard: every action is disabled
  --stacks DIR      Mount only this folder of compose projects (repeat for more)
                    instead of finding them. --stacks auto finds them again,
                    --stacks none mounts none (no Rebuild or compose editor).
                    (default: auto, the folders of the compose projects of this
                    host's containers and the folders they build from, looked up
                    again on every run)
  --compose-root DIR
                    Folder for projects created in Captain's Compose tab, created
                    and mounted at the same path. --compose-root none turns it off.
                    (default: /opt/stacks as root, ~/stacks otherwise)
  --no-compose-edit Mount the folders read-only: compose files can be viewed and
                    rebuilt but not edited or created in Captain. --compose-edit
                    turns editing back on. (default: editing on)
  --no-https        Serve plain HTTP. --https turns HTTPS back on. (default: HTTPS
                    with Captain's own certificate for new installs; installs from
                    before 0.15.0 keep HTTP until you pass --https)
  --https-host NAME Also put this name or address in Captain's certificate, e.g.
                    captain.home.arpa (repeat for more; --https-host none clears
                    them). This host's LAN address and name are put in it anyway.
  -h, --help        Show this help

Run it again to upgrade or to change an option; options you leave out keep their value.
Run it again after adding a compose project, to mount its folder.
EOF
}

if [ -t 1 ]; then B=$(printf '\033[1m'); D=$(printf '\033[2m'); R=$(printf '\033[0m'); else B=; D=; R=; fi
step() { printf '%s==>%s %s\n' "$B" "$R" "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# .env values are written single-quoted so Compose takes them literally ($, # and spaces included).
env_get() { # KEY: print its value from $env_file
  sed -n "s/^$1=//p" "$env_file" | tail -n 1 | sed "s/^'\(.*\)'\$/\1/"
}
env_set() { # KEY VALUE: replace or append the line in $env_file
  K=$1 V=$2 awk 'BEGIN { k = ENVIRON["K"]; line = k "='\''" ENVIRON["V"] "'\''" }
    index($0, k "=") == 1 { if (!done) print line; done = 1; next }
    { print }
    END { if (!done) print line }' "$env_file" >"$env_file.tmp"
  mv "$env_file.tmp" "$env_file"
}

detect_stacks() { # print the folders of this host's compose projects, one per line
  docker ps -a --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null
  # And the folders they build from, which can be outside them (context: ..).
  docker ps -a --format '{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.project.config_files"}}' 2>/dev/null |
    sort -u | while IFS='|' read -r p d f; do
      if [ -n "$p" ] && [ -n "$d" ] && [ -n "$f" ] && [ -d "$d" ]; then build_contexts "$p" "$d" "$f"; fi
    done
}

build_contexts() { # PROJECT DIR FILES (comma-separated): print the build contexts of its compose files
  # As Captain's Settings page finds them (CONTEXTS_SCRIPT in server/src/core/captain-config.js).
  (
    set -f; p=$1; d=$2; fs=$3; set --
    IFS=,; for f in $fs; do set -- "$@" -f "$f"; done; unset IFS
    # shellcheck disable=SC2086 # $compose is one or two words
    env -i PATH="$PATH" HOME=/tmp $compose -p "$p" --project-directory "$d" "$@" config --format json 2>/dev/null
  ) | sed -n 's/^ *"context": "\(\/[^"\\]*\)",\{0,1\}$/\1/p'
}

lan_address() { # print this host's LAN address, if it has one
  a=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')
  [ -n "$a" ] || a=$(hostname -I 2>/dev/null | awk '{print $1}')
  printf %s "$a"
}

mount_list() { # read folders, one per line; print the ones to mount, comma-separated
  # Folders inside one already listed are covered by it; /, Captain's own folder, folders that
  # aren't there and paths that would break the compose file are skipped.
  LC_ALL=C sort -u |
    while IFS= read -r d; do
      case $d in "$dir" | / | '' | *[,:\"\\\$]*) continue ;; /*) [ -d "$d" ] && printf '%s\n' "$d" ;; esac
    done |
    awk '{ for (i = 1; i <= n; i++) if (index($0, kept[i] "/") == 1) next; kept[++n] = $0 }
      END { for (i = 1; i <= n; i++) printf "%s%s", (i > 1 ? "," : ""), kept[i] }'
}


main() {
  dir='' port='' bind='' password='' version='' read_only='' compose_edit='' stacks='' stacks_set='' croot=''
  https='' extra_hosts='' extra_set=''
  while [ $# -gt 0 ]; do
    case $1 in --*=*) opt=${1%%=*} val=${1#*=}; shift; set -- "$opt" "$val" "$@" ;; esac
    case $1 in
      -h | --help) usage; exit 0 ;;
      --read-only) read_only=true; shift; continue ;;
      --compose-edit) compose_edit=true; shift; continue ;;
      --no-compose-edit) compose_edit=false; shift; continue ;;
      --https) https=true; shift; continue ;;
      --no-https) https=false; shift; continue ;;
      --dir | --port | --bind | --password | --version | --stacks | --compose-root | --https-host)
        [ $# -ge 2 ] || die "$1 needs a value" ;;
      *) die "unknown option: $1 (see --help)" ;;
    esac
    case $1 in
      --dir) dir=$2 ;;
      --port) port=$2 ;;
      --bind) bind=$2 ;;
      --password) password=$2 ;;
      --version) version=${2#v} ;;
      --stacks) stacks="${stacks:+$stacks,}$2"; stacks_set=1 ;;
      --compose-root) croot=$2 ;;
      --https-host) extra_hosts="${extra_hosts:+$extra_hosts,}$2"; extra_set=1 ;;
    esac
    shift 2
  done

  [ -z "$port" ] || { [ "$port" -ge 1 ] 2>/dev/null && [ "$port" -le 65535 ]; } || die "--port must be a number from 1 to 65535"
  [ "$bind" != all ] || bind=0.0.0.0
  case $password in *"'"* | *'
'*) die "the password can't contain a single quote or a line break" ;; esac
  [ -z "$password" ] || [ ${#password} -ge 8 ] || die "the password needs at least 8 characters"
  case $version in *[!A-Za-z0-9._-]*) die "--version looks wrong: $version" ;; esac
  case ,$stacks, in
    ,auto, | ,none,) ;;
    *,auto,* | *,none,*) die "--stacks auto and --stacks none can't be mixed with folders" ;;
  esac
  [ "$stacks" != none ] || stacks=''
  old_ifs=$IFS; IFS=,
  for s in $stacks; do
    [ "$s" != auto ] || continue
    case $s in /*) ;; *) die "--stacks needs an absolute path: $s" ;; esac
    case $s in *[,:\"\\\$]*) die "--stacks paths can't contain , : \" \\ or \$" ;; esac
    [ -d "$s" ] || die "--stacks folder not found: $s"
  done
  IFS=$old_ifs
  case ,$extra_hosts, in
    ,none,) extra_hosts='' ;;
    *,none,*) die "--https-host none can't be mixed with names" ;;
    *[!A-Za-z0-9.:,-]*) die "--https-host takes a host name or an IP address: $extra_hosts" ;;
  esac
  case $croot in
    '' | none) ;;
    / | */) die "--compose-root needs a folder other than /, without a trailing slash" ;;
    *[,:\"\\\$]*) die "--compose-root can't contain , : \" \\ or \$" ;;
    /*) ;;
    *) die "--compose-root needs an absolute path: $croot" ;;
  esac

  # Docker and Compose v2
  command -v docker >/dev/null 2>&1 || die "Docker isn't installed. Get it from https://docs.docker.com/engine/install/"
  if ! docker info >/dev/null 2>&1; then
    if [ "$(id -u)" -ne 0 ] && [ -S /var/run/docker.sock ] && [ ! -w /var/run/docker.sock ]; then
      die "$(id -un) can't use Docker. Run it with sudo:  curl -fsSL $RAW/install.sh | sudo sh"
    fi
    die "can't reach the Docker daemon. Is it running?  (docker info)"
  fi
  if docker compose version >/dev/null 2>&1; then
    compose='docker compose'
  elif command -v docker-compose >/dev/null 2>&1; then
    compose=docker-compose
  else
    die "Docker Compose isn't installed. Get it from https://docs.docker.com/compose/install/"
  fi
  cv=$($compose version --short 2>/dev/null || echo 0)
  [ "${cv%%.*}" -ge 2 ] 2>/dev/null || die "Docker Compose v2 is needed (found ${cv:-unknown})"

  # Where. An existing Captain installed by this script is upgraded in place.
  existing=$(docker ps -aq --filter "name=^${NAME}\$")
  if [ -n "$existing" ]; then
    wd=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$existing")
    if [ -z "$dir" ] && [ -n "$wd" ] && [ -f "$wd/$MARKER" ]; then dir=$wd; fi
  fi
  if [ -z "$dir" ]; then
    if [ "$(id -u)" -eq 0 ]; then dir=/opt/captain; else dir=${HOME:?}/captain; fi
  fi
  case $dir in /*) ;; *) dir=$(pwd)/$dir ;; esac
  dir=${dir%/}
  if [ -n "$existing" ] && [ "${wd:-}" != "$dir" ]; then
    if [ -n "${wd:-}" ]; then how="from $wd"; else how="with docker run"; fi
    die "a container named $NAME already exists (started $how).
Remove it first, e.g. with:  curl -fsSL $RAW/uninstall.sh | sh"
  fi
  if [ ! -f "$dir/$MARKER" ] && [ -e "$dir/docker-compose.yml" ]; then
    die "$dir already has a docker-compose.yml that this script didn't write. Pick another --dir."
  fi

  if [ "$(id -u)" -eq 0 ]; then default_root=/opt/stacks; else default_root=${HOME:?}/stacks; fi
  mkdir -p "$dir"
  env_file=$dir/.env
  umask 077
  if [ -f "$dir/$MARKER" ] && [ -f "$env_file" ]; then
    upgrade=1
    step "Upgrading Captain in $dir"
    # Installed before compose editing existed: take the new defaults (find and mount the
    # project folders, editing on) unless this run says otherwise.
    if ! grep -q '^COMPOSE_EDIT=' "$env_file"; then
      env_set COMPOSE_EDIT true
      [ -n "$(env_get STACKS)" ] || env_set STACKS auto
    fi
    grep -q '^COMPOSE_ROOT=' "$env_file" || env_set COMPOSE_ROOT "$default_root"
  else
    upgrade=''
    step "Installing Captain in $dir"
    cat >"$env_file" <<EOF
# Captain's container settings. Change them on Captain's Settings page, which rewrites this file
# and restarts Captain, or here and re-run install.sh. Everything else (the password, scans,
# tokens, the proxy...) is set in Captain. Any other variable from docs/settings.md can be added
# here too; it takes the place of the value from the Settings page until it's changed there.
# STACKS: folders of compose projects, mounted at the same path for Rebuild and the compose
# editor. auto = found from this host's containers on every run of install.sh.
CAPTAIN_VERSION='latest'
PORT='8787'
BIND=''
STACKS='auto'
# New projects made in Captain's Compose tab go here (created and mounted at the same path).
COMPOSE_ROOT='$default_root'
# true: the STACKS folders are mounted writable and admins can edit compose files in Captain
# (each save is reviewed, checked and can be undone). false: mounted read-only.
COMPOSE_EDIT='true'
READ_ONLY='false'
# true: HTTPS with Captain's own certificate (or yours: HTTPS_CERT_FILE and HTTPS_KEY_FILE).
# HTTPS_HOSTS: the names it's made for, found again on every run of install.sh;
# HTTPS_EXTRA_HOSTS: more of them, from --https-host.
HTTPS='true'
EOF
  fi
  [ -z "$password" ] || env_set ADMIN_PASSWORD "$password"
  [ -z "$port" ] || env_set PORT "$port"
  [ -z "$bind" ] || env_set BIND "$( [ "$bind" = 0.0.0.0 ] || printf %s "$bind")"
  [ -z "$version" ] || env_set CAPTAIN_VERSION "$version"
  [ -z "$read_only" ] || env_set READ_ONLY true
  [ -z "$compose_edit" ] || env_set COMPOSE_EDIT "$compose_edit"
  [ -z "$stacks_set" ] || env_set STACKS "$stacks"
  case $croot in '') ;; none) env_set COMPOSE_ROOT '' ;; *) env_set COMPOSE_ROOT "$croot" ;; esac
  [ -z "$https" ] || env_set HTTPS "$https"
  [ -z "$extra_set" ] || env_set HTTPS_EXTRA_HOSTS "$extra_hosts"
  # The names Captain's certificate is made for: this host's LAN address and name, and the address
  # Captain is bound to. Inside its container Captain can't see them. Names found before are kept,
  # as are the ones Captain's Settings page added.
  hosts=$(env_get HTTPS_HOSTS)
  for h in "$(lan_address)" "$(hostname 2>/dev/null || true)" "$(env_get BIND)"; do
    h=$(printf %s "$h" | tr '[:upper:]' '[:lower:]')
    case $h in '' | localhost | 127.* | ::1 | 0.0.0.0 | :: | *[!a-z0-9.:-]*) continue ;; esac
    case ,$hosts, in *,"$h",*) ;; *) hosts="${hosts:+$hosts,}$h" ;; esac
  done
  [ "$hosts" = "$(env_get HTTPS_HOSTS)" ] || env_set HTTPS_HOSTS "$hosts"
  echo "Installed by Captain's install.sh. uninstall.sh deletes this folder only when this file is here." >"$dir/$MARKER"

  # The compose file is rewritten on every run from .env, so upgrades pick up changes to it.
  root=$(env_get COMPOSE_ROOT)
  [ -z "$root" ] || (umask 022 && mkdir -p "$root") || die "can't create the stacks folder $root"
  stacks=$(env_get STACKS)
  mounts=$( { [ -z "$root" ] || printf '%s\n' "$root"
    if [ "$stacks" = auto ]; then detect_stacks; else printf '%s\n' "$stacks" | tr , '\n'; fi; } | mount_list)
  edit=$(env_get COMPOSE_EDIT)
  [ "$(env_get READ_ONLY)" != true ] || edit=false
  bind=$(env_get BIND)
  # shellcheck disable=SC2016 # ${...} here is for Compose to expand, not the shell
  if [ -n "$bind" ]; then ports='"${BIND}:${PORT:-8787}:8787"'; else ports='"${PORT:-8787}:8787"'; fi
  {
    cat <<EOF
# Written by Captain's install.sh: settings live in .env, and re-running install.sh rewrites this file.
name: captain
services:
  captain:
    image: $IMAGE:\${CAPTAIN_VERSION:-latest}
    container_name: $NAME
    restart: unless-stopped
    ports:
      - $ports
    environment:
      ADMIN_PASSWORD: \${ADMIN_PASSWORD:-}
      SESSION_SECRET: \${SESSION_SECRET:-}
      SECURE_COOKIE: \${SECURE_COOKIE:-false}
      TRUST_PROXY: \${TRUST_PROXY:-}
      READ_ONLY: \${READ_ONLY:-false}
      COMPOSE_EDIT: \${COMPOSE_EDIT:-false}
      COMPOSE_ROOT: \${COMPOSE_ROOT:-}
      SCAN_INTERVAL_HOURS: \${SCAN_INTERVAL_HOURS:-0}
      UPDATE_CHECK: \${UPDATE_CHECK:-true}
      TRIVY_DB_REPOSITORY: \${TRIVY_DB_REPOSITORY:-}
      COPA_BUILDKIT_ADDR: \${COPA_BUILDKIT_ADDR:-}
      # Passed on only when set in .env; when it isn't, Captain uses its default.
      HTTPS:
      HTTPS_HOSTS:
      HTTPS_EXTRA_HOSTS:
      HTTPS_CERT_FILE:
      HTTPS_KEY_FILE:
      MIN_FREE_DISK_MB:
      DEPLOY_HEALTH_CHECK:
      DEPLOY_HEALTH_TIMEOUT_SEC:
      POLICY_REQUIRE_HEALTH_CHECK:
      PATCH_MAX_AGE_DAYS:
      ROLLOUT_ONE_BY_ONE:
      ROLLOUT_WAIT_TIMEOUT_SEC:
      TRIVY_JAVA_DB_REPOSITORY:
      ACTION_HISTORY_MAX:
      ACTION_HISTORY_DAYS:
      NOTIFY_WEBHOOK_URL:
      CAPTAIN_WEBHOOK_TOKEN:
      CAPTAIN_ADMIN_TOKEN:
      CAPTAIN_OPERATOR_TOKEN:
      CAPTAIN_VIEWER_TOKEN:
      CAPTAIN_SSO_HEADER:
      CAPTAIN_SSO_TRUST_PROXY:
      CAPTAIN_SSO_ROLE:
      CAPTAIN_ENVIRONMENTS:
      DOCKER_CONFIG:
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - captain-data:/data
EOF
    if [ "$edit" = true ]; then mode=''; else mode=':ro'; fi
    old_ifs=$IFS; IFS=,
    for s in $mounts; do printf '      - "%s:%s%s"\n' "$s" "$s" "$mode"; done
    IFS=$old_ifs
    printf '\nvolumes:\n  captain-data:\n'
  } >"$dir/docker-compose.yml"

  # Compose takes a variable from the shell before .env: clear Captain's own (the ones the compose
  # file reads), so an exported PORT or DOCKER_CONFIG can't change Captain. The update helper and
  # the Settings page read only .env, too.
  own=$(sed -n 's/^      \([A-Z][A-Z0-9_]*\):.*/\1/p' "$dir/docker-compose.yml")
  # shellcheck disable=SC2086 # $own is a list of names
  in_dir() { (cd "$dir" && unset $own PORT BIND CAPTAIN_VERSION && $compose "$@"); }
  step "Pulling $IMAGE:$(env_get CAPTAIN_VERSION)"
  in_dir pull --quiet
  step "Starting Captain"
  in_dir up -d --remove-orphans

  # The image's own healthcheck first runs after 30s, so probe it directly.
  i=0
  until docker exec "$NAME" node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; do
    i=$((i + 1))
    if [ "$i" -ge 60 ] || [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != true ]; then
      docker logs --tail 20 "$NAME" >&2 || true
      die "Captain didn't start. Its last log lines are above."
    fi
    sleep 1
  done

  port=$(env_get PORT)
  case $bind in
    '') host=$(lan_address); [ -n "$host" ] || host=localhost ;;
    127.* | ::1 | localhost) host=localhost ;;
    *:*) host="[$bind]" ;;
    *) host=$bind ;;
  esac
  running=$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$NAME" 2>/dev/null || true)

  echo
  printf '%sCaptain%s%s is running.%s\n\n' "$B" "${running:+ $running}" "" "$R"
  if [ "$(env_get HTTPS)" = true ]; then
    printf '  Open      https://%s:%s\n' "$host" "$port"
    fp=$(docker logs "$NAME" 2>&1 | sed -n 's/^HTTPS certificate: .*SHA-256 \([0-9A-F:]*\).*/\1/p' | tail -n 1)
    if docker logs "$NAME" 2>&1 | grep 'HTTPS certificate:' | tail -n 1 | grep -q 'your own'; then
      printf '  HTTPS     your certificate, SHA-256 %s\n' "${fp:-unknown}"
    else
      printf '  HTTPS     Captain'"'"'s own certificate: the browser warns until you trust it. Download\n'
      printf '            it on Settings > Access; its SHA-256 fingerprint is\n'
      printf '            %s%s%s\n' "$B" "${fp:-unknown}" "$R"
    fi
  else
    printf '  Open      http://%s:%s\n' "$host" "$port"
  fi
  # Not set up yet (no password anywhere): Captain printed a setup code in its log.
  code=''
  if [ "$(docker exec "$NAME" node -e "fetch('http://127.0.0.1:8787/api/me').then(r=>r.json()).then(j=>console.log(j.setup?'yes':'no')).catch(()=>console.log('no'))" 2>/dev/null)" = yes ]; then
    code=$(docker logs "$NAME" 2>&1 | sed -n 's/^Setup code: \([A-Z0-9-]*\).*/\1/p' | tail -n 1)
  fi
  if [ -n "$code" ]; then
    printf '  Setup code  %s%s%s   %s(enter it on the page to pick your password)%s\n' "$B" "$code" "$R" "$D" "$R"
  elif [ -n "$password" ]; then
    printf '  Password  the one you gave with --password\n'
  else
    printf '  Password  unchanged\n'
  fi
  printf '  Settings  on the Settings page; container settings in %s\n' "$env_file"
  [ -z "$root" ] || printf '  Stacks    %s (new projects from the Compose tab)\n' "$root"
  if [ -z "$mounts" ]; then
    printf '  Projects  none mounted: Rebuild and the compose editor are off%s\n' "$( [ "$(env_get STACKS)" = auto ] && printf ' (no compose projects found)')"
  else
    if [ "$edit" = true ]; then how='editable'; else how='read-only'; fi
    printf '  Projects  %s\n' "$(printf %s "$mounts" | tr , '\n' | awk -v h="$how" 'NR == 1 { printf "%s (%s)", $0, h; next } { printf "\n            %s", $0 }')"
  fi
  echo
  echo "Captain can control every container on this host. Keep it on your LAN or behind a VPN,"
  echo "and don't expose it to the internet directly."
  [ -n "$upgrade" ] || printf '\nUpgrade:    re-run this script\nUninstall:  curl -fsSL %s/uninstall.sh | sh\n' "$RAW"
}

main "$@"
