#!/usr/bin/env bash
# Only this step receives a write token. Never execute an uploaded file.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_SHA:?}" "${MODE:?}" "${EXPECTED:?}"
[[ $GITHUB_REPOSITORY == trouvai11e/zwrt-sing-box-g7615av5-build ]]
[[ $GITHUB_RUN_ID =~ ^[1-9][0-9]{0,14}$ && $GITHUB_SHA =~ ^[0-9a-f]{40}$ ]]
[[ ${GITHUB_RUN_NUMBER:?} =~ ^[1-9][0-9]*$ ]]
[[ $EXPECTED =~ ^[0-9a-f]{64}$ ]]
files=(build-info.json sing-box-linux-arm64-zxsec.gz SHA256SUMS)
case "$MODE" in
  full) files+=(sysupgrade.bin initramfs.itb config.buildinfo) ;;
  sing-box) ;;
  *) exit 2 ;;
esac
root=$PWD
renderer=$(realpath "$(dirname "$0")/release-notes.cjs")
cd "$1"
printf '%s  SHA256SUMS\n' "$EXPECTED" | sha256sum -c - >&2
sha256sum -c --strict SHA256SUMS >&2
tag="g7615av5-$MODE-$GITHUB_RUN_ID"
base="repos/$GITHUB_REPOSITORY/releases"
releases=$(gh api "$base?per_page=100" --paginate --slurp |
  jq -ce '[.[][] | {id, tag_name, target_commitish, draft, prerelease, published_at}]')
prev=$(jq -ce --arg tag "$tag" 'map(select(.tag_name==$tag)) |
  if length>1 then error("duplicate tag") else . end' <<<"$releases")
rendered=$(env -u GH_TOKEN -u GITHUB_TOKEN node "$renderer" "$root" <<<"$releases")
title=$(jq -er .title <<<"$rendered")
notes=$(jq -er .notes <<<"$rendered")
pending="附件尚未上传并校验完毕，请勿发布。"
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
  for attempt in 1 2 3; do
    saved=$(state)
    asset=$(jq -er --arg name "$name" '[.assets[]|select(.name==$name)] |
      if length==0 then "missing"
      elif length>1 then error("duplicate asset")
      elif .[0].state=="starter" then .[0].id
      else "verify" end' <<<"$saved")
    if [[ $asset == verify ]]; then
      check_asset "$name" <<<"$saved"
      break
    elif [[ $asset != missing ]]; then
      [[ $asset =~ ^[1-9][0-9]*$ ]]
      gh api "$base/assets/$asset" --method DELETE --silent
    fi
    if timeout -k 10s 10m gh api --method POST -H 'Content-Type: application/octet-stream' --input "$name" \
      "https://uploads.github.com/$base/$id/assets?name=$name" --silent; then
      break
    fi
    if (( attempt == 3 )); then
      saved=$(state)
      check_asset "$name" <<<"$saved"
    else
      sleep "$attempt"
    fi
  done
done
saved=$(state)
[[ $(jq '.assets|length' <<<"$saved") -eq "${#files[@]}" ]]
for name in "${files[@]}"; do check_asset "$name" <<<"$saved"; done
# Keep the run identity explicit when replacing the pending draft notes.
gh api "$base/$id" --method PATCH -f body="$notes" -f name="$title" -f tag_name="$tag" \
  -f target_commitish="$GITHUB_SHA" -F draft=true --silent
if [[ -n ${CANDIDATE_PR:-} ]]; then
  state | jq -ce '{id,html_url,tag_name,asset_ids:(.assets | map({key:.name,value:.id}) | from_entries)}'
else
  state | jq -r .html_url
fi
