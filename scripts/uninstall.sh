#!/bin/sh
# Remove Captain (https://github.com/aimansam/captain): its container, image and, if install.sh
# created it, its folder. Its data volume is kept unless you say so.
#
#   curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/uninstall.sh | sh
#
# Everything runs inside main(), so a download cut short runs nothing.
set -eu

IMAGE=ghcr.io/aimansam/captain
MARKER=.captain-install

usage() {
  cat <<'EOF'
Remove Captain: its container, network and image, and the folder install.sh created
(docker-compose.yml and .env with the password). Captain's data volume (scan results,
vulnerability database, rebuild history) is kept unless you agree to delete it.

Usage: uninstall.sh [options]
  (piped:  curl -fsSL .../uninstall.sh | sh -s -- [options])

Options:
  --dir DIR     Folder install.sh used, if Captain's container is already gone
  --name NAME   Captain's container name (default: captain)
  --purge       Delete the data volume too
  -y, --yes     Don't ask. Keeps the data volume unless --purge is given.
  -h, --help    Show this help

Your other containers, images and volumes are never touched. A folder that install.sh
didn't create (a git clone, your own compose project) is left in place.
EOF
}

if [ -t 1 ]; then B=$(printf '\033[1m'); R=$(printf '\033[0m'); else B=; R=; fi
step() { printf '%s==>%s %s\n' "$B" "$R" "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# Questions are read from the terminal, so they work when the script itself comes from a pipe.
ask() { # QUESTION: true if answered yes
  printf '%s [y/N] ' "$1" >/dev/tty
  read -r answer </dev/tty || answer=''
  case $answer in [Yy] | [Yy][Ee][Ss]) return 0 ;; *) return 1 ;; esac
}

main() {
  dir='' name=captain purge='' yes=''
  while [ $# -gt 0 ]; do
    case $1 in --*=*) opt=${1%%=*} val=${1#*=}; shift; set -- "$opt" "$val" "$@" ;; esac
    case $1 in
      -h | --help) usage; exit 0 ;;
      --purge) purge=1; shift ;;
      -y | --yes) yes=1; shift ;;
      --dir | --name)
        [ $# -ge 2 ] || die "$1 needs a value"
        if [ "$1" = --dir ]; then dir=$2; else name=$2; fi
        shift 2 ;;
      *) die "unknown option: $1 (see --help)" ;;
    esac
  done
  if [ -z "$yes" ] && ! ( : </dev/tty ) 2>/dev/null; then
    die "no terminal to ask questions on. Re-run with --yes (add --purge to delete the data too)."
  fi

  command -v docker >/dev/null 2>&1 || die "Docker isn't installed, so there's no Captain to remove."
  if ! docker info >/dev/null 2>&1; then
    if [ "$(id -u)" -ne 0 ] && [ -S /var/run/docker.sock ] && [ ! -w /var/run/docker.sock ]; then
      die "$(id -un) can't use Docker. Run it with sudo:  ... | sudo sh"
    fi
    die "can't reach the Docker daemon. Is it running?  (docker info)"
  fi

  # What is there
  cid=$(docker ps -aq --filter "name=^${name}\$")
  image='' volume='' bind_data='' project='' wd=''
  if [ -n "$cid" ]; then
    image=$(docker inspect -f '{{.Config.Image}}' "$cid")
    source=$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.source"}}' "$cid")
    case "$image $source" in
      *captain*) ;;
      *) die "the container named $name runs $image, which doesn't look like Captain. Nothing was removed." ;;
    esac
    project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$cid")
    wd=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$cid")
    volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{if eq .Type "volume"}}{{.Name}}{{end}}{{end}}{{end}}' "$cid")
    bind_data=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{if eq .Type "bind"}}{{.Source}}{{end}}{{end}}{{end}}' "$cid")
  fi
  if [ -z "$dir" ]; then
    for d in "$wd" /opt/captain "${HOME:-/nonexistent}/captain"; do
      if [ -n "$d" ] && [ -f "$d/$MARKER" ]; then dir=$d; break; fi
    done
  fi
  dir=${dir%/}
  if [ -z "$volume" ] && [ -z "$cid" ]; then
    # Container already gone: find the volume install.sh's compose file creates.
    volume=$(docker volume ls -q --filter label=com.docker.compose.project=captain --filter label=com.docker.compose.volume=captain-data)
    project=captain
  fi
  [ -z "$project" ] || networks=$(docker network ls -q --filter "label=com.docker.compose.project=$project")
  images=$(docker image ls --format '{{.Repository}}:{{.Tag}}' "$IMAGE" | grep -v ':<none>$' | tr '\n' ' ' || true)
  case " $images " in *" $image "*) ;; *) [ -z "$image" ] || images="$image $images" ;; esac
  removable_dir=''
  [ -z "$dir" ] || [ ! -f "$dir/$MARKER" ] || removable_dir=$dir

  if [ -z "$cid" ] && [ -z "$volume" ] && [ -z "$removable_dir" ] && [ -z "$images" ]; then
    echo "Captain isn't installed here: no container named $name, no Captain image, volume or install folder."
    exit 0
  fi

  if [ -n "$cid$images$removable_dir" ]; then
    echo "${B}This removes:${R}"
    [ -z "$cid" ] || printf '  container  %s (%s)\n' "$name" "$image"
    for i in $images; do printf '  image      %s\n' "$i"; done
    [ -z "$removable_dir" ] || printf '  folder     %s (docker-compose.yml, and .env with the password)\n' "$removable_dir"
  fi
  if [ -n "$volume" ]; then
    if [ -n "$purge" ]; then echo "${B}Deletes, as --purge asks:${R}"; else echo "${B}Kept unless you say so:${R}"; fi
    printf '  volume     %s (scan results, vulnerability database, rebuild history)\n' "$volume"
  fi
  [ -z "$bind_data" ] || printf '  Left in place: %s, the folder mounted as its data\n' "$bind_data"
  if [ -n "$wd" ] && [ "$wd" != "$removable_dir" ]; then
    printf '  Left in place: %s (install.sh didn'"'"'t create it)\n' "$wd"
  fi
  echo

  if [ -z "$yes" ]; then ask "Remove Captain?" || { echo "Nothing was removed."; exit 0; }; fi
  if [ -n "$volume" ] && [ -z "$purge" ] && [ -z "$yes" ]; then
    if ask "Also delete its data volume $volume? This can't be undone."; then purge=1; fi
  fi

  if [ -n "$cid" ]; then
    step "Removing container $name"
    docker rm -f "$cid" >/dev/null
  fi
  for n in ${networks:-}; do
    # Only succeeds once nothing else uses the network, so a shared compose project is left working.
    docker network rm "$n" >/dev/null 2>&1 || true
  done
  for i in $images; do
    if docker image rm "$i" >/dev/null 2>&1; then
      step "Removed image $i"
    else
      echo "    kept image $i: another container still uses it"
    fi
  done
  if [ -n "$volume" ]; then
    if [ -n "$purge" ]; then
      step "Deleting data volume $volume"
      docker volume rm "$volume" >/dev/null
    else
      echo "    kept data volume $volume (delete it later with: docker volume rm $volume)"
    fi
  fi
  if [ -n "$removable_dir" ]; then
    case $removable_dir in / | /opt | /root | /home | "${HOME:-/}") die "refusing to delete $removable_dir" ;; esac
    step "Deleting $removable_dir"
    rm -rf -- "$removable_dir"
  fi
  echo
  echo "Captain is uninstalled."
}

main "$@"
