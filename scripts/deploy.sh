#!/usr/bin/env bash
# Build from this script's release archive; retain the existing Compose/env/data.
set -euo pipefail
umask 077

deploy_dir=$(realpath "${1:?Usage: deploy.sh DEPLOY_DIR SHA}")
revision=${2:?Missing revision}
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid revision' >&2; exit 1; }
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
test -f "$deploy_dir/.env.local"
test -f "$deploy_dir/docker-compose.yml"
test -d "$deploy_dir/data"
exec 9> "$deploy_dir/.deploy.lock"
flock -w 1800 9

compose=(docker compose --project-directory "$deploy_dir" --env-file "$deploy_dir/.env.local" -f "$deploy_dir/docker-compose.yml")
image="cortex-release:$revision"
release_id="$(date -u +%Y%m%dT%H%M%SZ)-${revision:0:12}-$$"
candidate="nexus-preflight-$release_id"
backup_dir="$deploy_dir/backups/cd-$release_id"
service_stopped=false
replacement_started=false
cleanup() {
  local result=$?
  trap - EXIT
  docker rm -fv "$candidate" >/dev/null 2>&1 || true
  if $service_stopped && ! $replacement_started; then
    echo 'Deployment interrupted before replacement; restarting the original container.' >&2
    "${compose[@]}" start cortex || true
  fi
  if (( result != 0 )) && $replacement_started; then
    echo "Deployment failed after replacement. Preserve current data; inspect $backup_dir before recovery." >&2
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

is_current() {
  if [[ -n ${NEXUS_MAIN_REPOSITORY:-} ]]; then
    local current
    current=$(git ls-remote "$NEXUS_MAIN_REPOSITORY" refs/heads/main | cut -f1)
    test -n "$current"
    if [[ "$current" != "$revision" ]]; then
      echo "Skipping superseded revision $revision; main is $current."
      exit 0
    fi
  fi
}
wait_ready() {
  local container=$1
  for ((attempt=0; attempt<60; attempt++)); do
    if docker exec "$container" wget -qO /dev/null http://127.0.0.1:30090/healthz; then
      return 0
    fi
    sleep 2
  done
  echo 'Container did not become ready.' >&2
  return 1
}
smoke() {
  docker exec -i "$1" node --input-type=module - "${2:-http://127.0.0.1:30090}" < "$source_dir/scripts/check-deployment.mjs"
}

is_current
docker build --label "org.opencontainers.image.revision=$revision" \
  --label nexus.source.dirty=false -t "$image" "$source_dir"

# The image's anonymous /app/data volume is isolated and removed with this container.
docker run -d --name "$candidate" -e COOKIE_SECURE=false "$image" >/dev/null
wait_ready "$candidate"
smoke "$candidate"
docker rm -fv "$candidate" >/dev/null
is_current

container=$("${compose[@]}" ps -q cortex)
test -n "$container"
old_image=$(docker inspect --format '{{.Image}}' "$container")
live_tag=$(docker inspect --format '{{.Config.Image}}' "$container")
# The existing deployment must use a mutable tag, never an image digest.
[[ "$live_tag" != sha256:* && "$live_tag" != *@* ]]
rollback="cortex-rollback:$release_id"
docker tag "$old_image" "$rollback"
mkdir -p "$backup_dir"
cp -p "$deploy_dir/docker-compose.yml" "$deploy_dir/.env.local" "$backup_dir/"
printf 'revision=%s\nimage=%s\nprevious_image=%s\nrollback=%s\nlive_tag=%s\n' \
  "$revision" "$image" "$old_image" "$rollback" "$live_tag" > "$backup_dir/release.txt"

service_stopped=true
"${compose[@]}" stop -t 30 cortex
# Docker can read the root-owned credential directories while preserving ownership/modes.
docker run --rm --user 0 --entrypoint sh \
  --mount "type=bind,src=$deploy_dir/data,dst=/backup/data,readonly" \
  --mount "type=bind,src=$backup_dir,dst=/out" "$image" \
  -c 'set -eu; umask 077; tar czpf /out/data.tgz -C /backup data; tar tzf /out/data.tgz > /dev/null'
docker tag "$image" "$live_tag"
replacement_started=true
"${compose[@]}" up -d --no-build --pull never cortex
container=$("${compose[@]}" ps -q cortex)
wait_ready "$container"
smoke "$container"
smoke "$container" "${NEXUS_PUBLIC_URL:-http://115.190.3.4:30090}"
for ((attempt=0; attempt<30; attempt++)); do
  if [[ $(docker inspect --format '{{.State.Health.Status}}' "$container") == healthy ]]; then
    echo "Deployed $revision. Rollback image: $rollback; full data backup: $backup_dir/data.tgz"
    exit 0
  fi
  sleep 2
done
echo 'Compose healthcheck did not become healthy.' >&2
exit 1
