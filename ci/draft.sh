#!/usr/bin/env bash
# Only this step receives a write token. Never execute an uploaded file.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_SHA:?}" "${MODE:?}" "${EXPECTED:?}"
[[ $GITHUB_REPOSITORY == trouvai11e/zwrt-sing-box-g7615av5-build ]]
[[ $GITHUB_RUN_ID =~ ^[0-9]+$ && $GITHUB_SHA =~ ^[0-9a-f]{40}$ ]]
[[ $EXPECTED =~ ^[0-9a-f]{64}$ ]]
files=(build-info.json sing-box-linux-arm64-zxsec.gz SHA256SUMS)
case "$MODE" in
  full) files+=(sysupgrade.bin initramfs.itb config.buildinfo) ;;
  sing-box) ;;
  *) exit 2 ;;
esac
cd "$1"
printf '%s  SHA256SUMS\n' "$EXPECTED" | sha256sum -c -
sha256sum -c --strict SHA256SUMS
tag="g7615av5-$MODE-$GITHUB_RUN_ID"
base="repos/$GITHUB_REPOSITORY/releases"
title="G7615AV5 $MODE · ${GITHUB_SHA:0:12}"
notes="Build $GITHUB_SHA · https://github.com/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID
Verify SHA256SUMS before use. Review hardware compatibility before flashing."
if [[ $MODE == full ]]; then
  notes+=$'\nNNP firmware is subject to its separate non-commercial distribution terms. See LICENSE.nnp-firmware in the pinned ZWRT source.'
fi
pending="Incomplete upload. $notes"
prev=$(gh api "$base?per_page=100" --paginate --slurp |
  jq -ce --arg tag "$tag" '[.[][]|select(.tag_name==$tag)] | if length>1 then error("duplicate tag") else . end')
if [[ $prev == '[]' ]]; then
  id=$(gh api "$base" --method POST -f tag_name="$tag" -f target_commitish="$GITHUB_SHA" \
    -F draft=true -f name="$title" -f body="$pending" --jq .id)
else
  id=$(jq -er --arg sha "$GITHUB_SHA" '.[0]|select(.draft==true and .target_commitish==$sha)|.id' <<<"$prev")
fi
[[ $id =~ ^[0-9]+$ ]]
state() {
  gh api "$base/$id" | jq -ce --arg tag "$tag" --arg sha "$GITHUB_SHA" \
    'select(.draft == true and .tag_name==$tag and .target_commitish==$sha)'
}
check_asset() {
  local name="$1" digest size
  digest=$(sha256sum "$name" | cut -d' ' -f1)
  size=$(stat -c %s "$name")
  jq -e --arg name "$name" --arg hash "sha256:$digest" --argjson size "$size" \
    '[.assets[]|select(.name==$name and .digest==$hash and .size==$size and .state=="uploaded")]|length==1' >/dev/null
}
for name in "${files[@]}"; do
  saved=$(state)
  if jq -e --arg name "$name" 'any(.assets[]; .name==$name)' <<<"$saved" >/dev/null; then
    check_asset "$name" <<<"$saved"
  else
    gh api --method POST -H 'Content-Type: application/octet-stream' --input "$name" \
      "https://uploads.github.com/$base/$id/assets?name=$name" --silent
  fi
done
saved=$(state)
[[ $(jq '.assets|length' <<<"$saved") -eq "${#files[@]}" ]]
for name in "${files[@]}"; do check_asset "$name" <<<"$saved"; done
gh api "$base/$id" --method PATCH -f body="$notes" --silent
state | jq -r .html_url
