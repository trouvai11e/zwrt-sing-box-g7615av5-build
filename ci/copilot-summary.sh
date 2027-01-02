#!/usr/bin/env bash
set -euo pipefail
mkdir -p tmp
root=$(mktemp -d "$PWD/tmp/copilot.XXXXXXXX")
cd "$root"
curl --proto '=https' --proto-redir '=https' --max-time 90 --retry 1 -fsSL \
  'https://github.com/github/copilot-cli/releases/download/v1.0.129/copilot-linux-x64.tar.gz' -o cli.tgz
echo 'b505a3226876543e5f24a20fe00916b80ece8d349a78e7ab6d37dcb368bddf87  cli.tgz' | sha256sum --check --status
tar -xzf cli.tgz
mkdir home empty
cd empty
export HOME="$root/home"
"$root/copilot" --no-auto-update --no-color --no-custom-instructions --disable-builtin-mcps \
  --available-tools=ask_user --no-ask-user --deny-tool=read,write,shell,url,memory \
  --max-autopilot-continues=0 --max-ai-credits=30 --model=auto --sync-session=off \
  --stream=off --output-format=json --usage-output-file="$root/usage.json" -p "$(cat)"
if [[ -s $root/usage.json ]]; then
  jq -r 'select(.totalNanoAiu | type == "number") | "Copilot · " + ((.totalNanoAiu / 1000000000) | tostring) + " AI Credits"' \
    "$root/usage.json" >> "$GITHUB_STEP_SUMMARY" || true
fi
