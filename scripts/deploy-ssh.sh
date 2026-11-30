#!/usr/bin/env bash
# Install a copy outside the checkout and use it as the SSH key's forced command.
set -euo pipefail
umask 077

if [[ ! ${SSH_ORIGINAL_COMMAND:-} =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  echo 'Only deploy <40-character main SHA> is allowed.' >&2
  exit 1
fi
revision=${BASH_REMATCH[1]}
deploy_dir=/home/wuzh/cortex
repository=https://github.com/Wodswos/nexus.git
state_dir="$HOME/.local/share/nexus-cd"
mkdir -p "$state_dir"
exec 8> "$state_dir/ssh.lock"
flock -w 1800 8
if [[ ! -d "$state_dir/source.git" ]]; then
  git init --bare "$state_dir/source.git" >/dev/null
fi
git --git-dir="$state_dir/source.git" fetch --no-tags --depth=1 "$repository" +refs/heads/main:refs/heads/main
current=$(git --git-dir="$state_dir/source.git" rev-parse refs/heads/main)
if [[ "$current" != "$revision" ]]; then
  echo "Skipping superseded revision $revision; main is $current."
  exit 0
fi
release_dir=$(mktemp -d "$state_dir/release.XXXXXXXX")
trap 'rm -rf "$release_dir"' EXIT
git --git-dir="$state_dir/source.git" archive "$revision" | tar -x -C "$release_dir"
NEXUS_MAIN_REPOSITORY="$repository" bash "$release_dir/scripts/deploy.sh" "$deploy_dir" "$revision"
