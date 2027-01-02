#!/usr/bin/env bash
# Use local Git history and a fake GitHub API. No token or network required.
set -euo pipefail
root=$(pwd)
mkdir -p tmp
work=$(mktemp -d "$root/tmp/draft.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export GITHUB_RUN_ID=123 GITHUB_RUN_NUMBER=7 GITHUB_REPOSITORY=trouvai11e/zwrt-sing-box-g7615av5-build
unset GH_TOKEN GITHUB_TOKEN PUBLISH
git init -q -b main "$work/source"
cd "$work/source"
git config user.name Fixture
git config user.email test@example.invalid
commit() { git commit --no-gpg-sign -q --allow-empty -m "$1"; }
commit 'docs: 上一版本'
git tag g7615av5-full-80
git switch -qc legacy-candidate
echo candidate > candidate
git add candidate
commit 'chore: 上一正式版候选'
git tag g7615av5-full-83
git switch -q main
git merge --no-ff -qm 'chore: 合并已发布的候选' legacy-candidate
legacy_merge=$(git rev-parse HEAD)
git switch -qc different-candidate
commit 'chore: 带不同主线内容的候选'
git tag g7615av5-full-84
git switch -q main
echo main > main
git add main
commit 'fix: 主线额外变更'
git merge --no-ff -qm 'chore: 合并含额外变更的候选' different-candidate
commit 'fix: 修复无线初始化'
GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_SHA
cat > "$work/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == release ]]; then
  [[ $2 == download && $3 == g7615av5-full-* && $4 == --pattern && $5 == build-info.json ]]
  [[ $6 == -O && $7 == - && $8 == --repo && $9 == "$GITHUB_REPOSITORY" ]]
  [[ $3 != g7615av5-full-85 ]] || exit 1
  jq -n --arg prior "$3" '
    {mode:"full",target:"zte_g7615av5",versions:{
      sing_box:{commit:("a"*40),version:"2.5.16"},
      zwrt:{commit:(if $prior=="g7615av5-full-95" then "](malformed)" else "b"*40 end)}}}'
  exit
fi
[[ $1 == api ]]
shift
db=$FAKE_DB
url="repos/$GITHUB_REPOSITORY/releases"
case "$1" in
  "$url?per_page=100&page=1")
    jq -n --slurpfile current "$db" '[
      {tag_name:"g7615av5-full-80",draft:false,prerelease:false,published_at:"2026-12-31"},
      {tag_name:"g7615av5-full-81",draft:true,prerelease:false},
      {tag_name:"g7615av5-full-82",draft:false,prerelease:true,published_at:"2026-12-31"}] + $current' ;;
  "$url")
    [[ $2 == --method && $3 == POST && $4 == --input && $5 == - ]]
    jq -e --arg tag "g7615av5-$MODE-$GITHUB_RUN_ID" --arg sha "$GITHUB_SHA" '
      select(.tag_name==$tag and .target_commitish==$sha and .draft and .name) +
      {id:42,prerelease:false,assets:[],html_url:"local-draft"}' >"$db"
    cat "$db" ;;
  "$url/42")
    if [[ $# != 1 ]]; then
      [[ $2 == --method && $3 == PATCH && $4 == --input && $5 == - ]]
      jq -e --slurpfile current "$db" 'select(.draft and .tag_name and .name) | $current[0] + .' >"$db.new"
      mv "$db.new" "$db"
    fi
    cat "$db" ;;
  "$url/assets/900")
    [[ $2 == --method && $3 == DELETE ]]
    jq -e 'select(.draft and any(.assets[]; .id==900 and .state=="starter")) |
      .assets |= map(select(.id!=900))' "$db" > "$db.new"
    mv "$db.new" "$db" ;;
  --method)
    [[ $2 == POST && $5 == --input && $7 == "https://uploads.github.com/$url/42/assets?name=$6" ]]
    if [[ $6 == "$FAIL_FILE" || ( $6 == "${FAIL_ONCE:-}" && ! -e $db.once ) ]]; then
      jq --arg name "$6" '.assets += [{id:900,name:$name,digest:null,size:0,state:"starter"}]' "$db" > "$db.new"
      mv "$db.new" "$db"
      if [[ $6 == "${FAIL_ONCE:-}" ]]; then touch "$db.once"; fi
      exit 25
    fi
    jq --arg name "$6" --arg hash "sha256:$(sha256sum "$6"|cut -d' ' -f1)" --argjson size "$(stat -c %s "$6")" \
      '.assets += [{id:(100 + (.assets|length)),name:$name,digest:$hash,size:$size,state:"uploaded"}]' "$db" > "$db.new"
    mv "$db.new" "$db" ;;
  *) exit 31 ;;
esac
MOCK
chmod +x "$work/gh"
export PATH="$work:$PATH" FAIL_FILE=''
test "$(command -v gh)" = "$work/gh"
export GH_TOKEN=offline GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF=refs/heads/main GITHUB_RUN_ATTEMPT=1
export SOURCE=pinned ARTIFACT_ID=99 GITHUB_STEP_SUMMARY="$work/summary"
mkdir tmp
draft() {
  node "$root/ci/release.cjs" draft >"$work/log" 2>&1 || return 1
  mv tmp/build-record.json "$work/result"
}
for MODE in sing-box full; do
  export MODE
  if [[ $MODE == full ]]; then sample=14-full; count=6; else sample=13-core; count=3; fi
  dir="$work/source/tmp/release"
  cp -r "$root/spec/cases/$sample.in/out" "$dir"
  version=2.5.17
  jq --arg sha "$GITHUB_SHA" --arg version "$version" '
    .commit=$sha | .sing_box_version=($version+"-zxsec-"+$sha[:12]) |
    .versions={sing_box:{commit:$sha,version:$version},zwrt:{commit:$sha},dashboard:{commit:$sha},
               go:{version:"1.26.12"},zig:{version:"0.14.1"}} |
    if .mode=="full" then .zwrt_release="25.12-SNAPSHOT" | .zwrt_revision=("r42-"+$sha[:10]) else . end
  ' "$root/spec/cases/$sample.in/out/build-info.json" >"$dir/build-info.json"
  mapfile -t names < <(cut -c67- "$dir/SHA256SUMS")
  (cd "$dir" && sha256sum -- "${names[@]}" >SHA256SUMS)
  export FAKE_DB="$work/$MODE.json"
  touch "$FAKE_DB"
  EXPECTED=$(sha256sum "$dir/SHA256SUMS" | cut -d' ' -f1)
  export EXPECTED
  LOCK=$(jq -r '.versions | to_entries[] | "["+.key+"]", (.value|to_entries[]|.key+" = "+(.value|tojson))' "$dir/build-info.json" | base64 -w0)
  export LOCK
  FAIL_FILE=sing-box-linux-arm64-zxsec.gz
  if draft; then exit 1; fi
  jq -e '.draft and (.assets|length==2) and .assets[0].state=="uploaded" and .assets[1].state=="starter"' "$FAKE_DB" >/dev/null
  FAIL_FILE=''
  FAIL_ONCE=SHA256SUMS GITHUB_RUN_ATTEMPT=2 draft || { cat "$work/log"; exit 1; }
  test -e "$FAKE_DB.once"
  jq '.name="stale draft"' "$FAKE_DB" > "$work/stale"
  mv "$work/stale" "$FAKE_DB"
  GITHUB_RUN_ATTEMPT=3 draft
  jq -e --arg tag "g7615av5-$MODE-123" --argjson n "$count" '
    .release_id==42 and .tag==$tag and .build_run_id=="123" and .build_attempt=="3" and .artifact_id=="99" and
    (.asset_ids|length==$n) and .asset_ids["build-info.json"]==100' "$work/result" >/dev/null
  jq -e --argjson n "$count" '.draft and .html_url=="local-draft" and (.assets|length==$n)' "$FAKE_DB" >/dev/null
  jq -e --arg version "$version" '(.name|contains("v"+$version) and endswith("Build 7") and test("[0-9]{4}\\.[0-9]{2}\\.[0-9]{2}"))
    and (.body|contains("修复无线初始化") and contains("SHA256SUMS") and contains("actions/runs/123"))' "$FAKE_DB" >/dev/null
  mkdir "$work/mismatch-$MODE"
  jq '.versions.sing_box.version="2.5.18"' "$dir/build-info.json" >"$work/mismatch-$MODE/build-info.json"
  if (cd "$work/mismatch-$MODE" && node "$root/ci/release-notes.cjs" "$work/source" <<<'[]' 2>/dev/null); then exit 1; fi
  if [[ $MODE == full ]]; then
    jq -e --arg range "/compare/g7615av5-full-80...$GITHUB_SHA" '(.name|startswith("ZWRT G7615AV5")) and
      (.body|contains("r42-") and contains("Trouvai11e") and contains("非商业") and
      contains($range) and contains("SagerNet/sing-box/compare/") and (contains("上一版本")|not))' "$FAKE_DB" >/dev/null
    notes() {
      jq -nc --arg tag "g7615av5-full-$1" '[{tag_name:$tag,draft:false,prerelease:false,published_at:"2026-12-31"}]' |
        (cd "$dir" && node "$root/ci/release-notes.cjs" "$work/source")
    }
    notes 83 | jq -e --arg range "/compare/$legacy_merge...$GITHUB_SHA" '
      .notes | contains($range) and contains("修复无线初始化") and
      (contains("合并已发布的候选")|not)' >/dev/null
    notes 84 | jq -e '.notes | contains("/compare/g7615av5-full-84...") and
      contains("主线额外变更") and contains("合并含额外变更的候选")' >/dev/null
    for id in 85 90 95; do git tag "g7615av5-full-$id"; done
    notes 85 | jq -e '.notes|contains("/compare/g7615av5-full-85...")' >/dev/null
    notes 90 | jq -e --arg head "$GITHUB_SHA" '.notes|contains("没有新增提交") and
      contains("SagerNet/sing-box/compare/"+("a"*40)+"..."+$head) and
      contains("fxfall/ZWRT/compare/"+("b"*40)+"..."+$head)' >/dev/null
    notes 95 | jq -e '.notes|contains("malformed")|not' >/dev/null
    prior='[{"tag_name":"g7615av5-full-85","draft":false,"prerelease":false,"published_at":"2026-12-31"}]'
    if (cd "$dir" && PUBLISH=false node "$root/ci/release-notes.cjs" "$work/source" <<<"$prior" 2>/dev/null); then exit 1; fi
    jq '.[0].has_build_info=false' <<<"$prior" |
      (cd "$dir" && PUBLISH=true node "$root/ci/release-notes.cjs" "$work/source") | jq -e '.previousVersions==null' >/dev/null
    mkdir "$work/invalid"
    jq '.zwrt_revision=("r0-"+.commit[:10])' "$dir/build-info.json" >"$work/invalid/build-info.json"
    if (cd "$work/invalid" && node "$root/ci/release-notes.cjs" "$work/source" <<<'[]' 2>/dev/null); then exit 1; fi
  else
    jq -e '(.name|startswith("sing-box")) and
      (.body|contains("上一版本") and contains("首次") and (contains("sysupgrade.bin")|not))' "$FAKE_DB" >/dev/null
  fi
  jq '.assets[0].digest="sha256:bad"' "$FAKE_DB" > "$work/bad"
  mv "$work/bad" "$FAKE_DB"
  if draft; then exit 1; fi
  jq '.draft=false' "$FAKE_DB" > "$work/published"
  mv "$work/published" "$FAKE_DB"
  if draft; then exit 1; fi
  mv "$dir" "$work/$MODE"
  echo "PASS $MODE starter recovery, retry, resume, duplicate, bad digest, published release"
done
