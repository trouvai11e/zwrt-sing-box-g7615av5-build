#!/usr/bin/env bash
# Exercise ci/draft.sh without a token, network access or a real repository.
set -euo pipefail
root=$(pwd)
mkdir -p tmp
work=$(mktemp -d "$root/tmp/draft.XXXXXXXX")
export FAKE_DB="$work/release.json"
export GITHUB_SHA=1111111111111111111111111111111111111111
export GITHUB_RUN_ID=123 GITHUB_REPOSITORY=trouvai11e/zwrt-sing-box-g7615av5-build
unset GH_TOKEN GITHUB_TOKEN
cat > "$work/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == api ]]
shift
db=$FAKE_DB
url="repos/$GITHUB_REPOSITORY/releases"
case "$1" in
  "$url?per_page=100")
    if [[ -f $db ]]; then jq -s '[.]' "$db"; else echo '[[]]'; fi ;;
  "$url")
    [[ "$*" == *"draft=true"* && "$*" == *"target_commitish=$GITHUB_SHA"* ]]
    jq -n --arg tag "g7615av5-$MODE-$GITHUB_RUN_ID" --arg sha "$GITHUB_SHA" \
      '{id:42,tag_name:$tag,target_commitish:$sha,draft:true,assets:[],html_url:"local-draft"}' > "$db"
    echo 42 ;;
  "$url/42")
    if [[ $# -eq 1 ]]; then cat "$db"; else
      [[ $2 == --method && $3 == PATCH && "$*" != *"draft=false"* ]]
    fi ;;
  --method)
    [[ $2 == POST && $5 == --input && $7 == "https://uploads.github.com/$url/42/assets?name=$6" ]]
    [[ $6 != "$FAIL_FILE" ]] || exit 25
    jq --arg name "$6" --arg hash "sha256:$(sha256sum "$6"|cut -d' ' -f1)" --argjson size "$(stat -c %s "$6")" \
      '.assets += [{name:$name,digest:$hash,size:$size,state:"uploaded"}]' "$db" > "$db.new"
    mv "$db.new" "$db" ;;
  *) exit 31 ;;
esac
MOCK
chmod +x "$work/gh"
export PATH="$work:$PATH" FAIL_FILE=''
test "$(command -v gh)" = "$work/gh"
draft() { bash "$root/ci/draft.sh" "$dir" >"$work/result" 2>&1; }
for MODE in sing-box full; do
  export MODE
  if [[ $MODE == full ]]; then dir=spec/cases/14-full.in/out; count=6; else dir=spec/cases/13-core.in/out; count=3; fi
  export FAKE_DB="$work/$MODE.json"
  EXPECTED=$(sha256sum "$dir/SHA256SUMS" | cut -d' ' -f1)
  export EXPECTED
  FAIL_FILE=sing-box-linux-arm64-zxsec.gz
  if draft; then exit 1; fi
  jq -e '.draft and (.assets|length==1)' "$FAKE_DB" >/dev/null
  FAIL_FILE=''
  draft || { cat "$work/result"; exit 1; }
  draft
  jq -e --argjson n "$count" '.draft and (.assets|length==$n)' "$FAKE_DB" >/dev/null
  jq '.assets[0].digest="sha256:bad"' "$FAKE_DB" > "$work/bad"
  mv "$work/bad" "$FAKE_DB"
  if draft; then exit 1; fi
  jq '.draft=false' "$FAKE_DB" > "$work/published"
  mv "$work/published" "$FAKE_DB"
  if draft; then exit 1; fi
  echo "PASS $MODE interrupted upload, resume, duplicate, bad digest, published release"
done
