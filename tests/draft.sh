#!/usr/bin/env bash
# Use local Git history and a fake GitHub API. No token or network required.
set -euo pipefail
root=$(pwd)
mkdir -p tmp
work=$(mktemp -d "$root/tmp/draft.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export GITHUB_RUN_ID=123 GITHUB_RUN_NUMBER=7 GITHUB_REPOSITORY=trouvai11e/zwrt-sing-box-g7615av5-build
unset GH_TOKEN GITHUB_TOKEN
git init -q -b main "$work/source"
cd "$work/source"
git config user.name Fixture
git config user.email test@example.invalid
commit() { git commit --no-gpg-sign -q --allow-empty -m "$1"; }
commit 'docs: 上一版本'
git switch -qc candidate
commit 'chore: 候选版本'
git tag g7615av5-full-80
git switch -q main
git merge --no-ff -qm 'chore: 合并候选版本' candidate
merge=$(git rev-parse HEAD)
git switch -qc next
commit 'chore: 下一候选版本'
git tag g7615av5-full-85
git switch -q main
touch changed
git add changed
commit 'fix: 主线变更'
git merge --no-ff -qm 'chore: 合并含额外变更' next
commit 'fix: 修复无线初始化'
GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_SHA
cat > "$work/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == api ]]
shift
db=$FAKE_DB
url="repos/$GITHUB_REPOSITORY/releases"
case "$1" in
  "$url?per_page=100")
    jq -n --slurpfile current "$db" '[
      ([{tag_name:"g7615av5-full-80",draft:false,prerelease:false,published_at:"2026-12-31"},
        {tag_name:"g7615av5-full-81",draft:true,prerelease:false},
        {tag_name:"g7615av5-full-82",draft:false,prerelease:true,published_at:"2026-12-31"}]),
      $current]' ;;
  "$url")
    [[ "$*" == *"draft=true"* && "$*" == *"target_commitish=$GITHUB_SHA"* ]]
    [[ $5 == "tag_name=g7615av5-$MODE-$GITHUB_RUN_ID" && ${11} == name=* ]]
    jq -n --arg tag "${5#tag_name=}" --arg name "${11#name=}" --arg sha "$GITHUB_SHA" \
      '{id:42,name:$name,tag_name:$tag,target_commitish:$sha,draft:true,prerelease:false,assets:[],html_url:"local-draft"}' > "$db"
    echo 42 ;;
  "$url/42")
    if [[ $# -eq 1 ]]; then cat "$db"; else
      [[ $2 == --method && $3 == PATCH && "$*" != *"draft=false"* ]]
      # A body-only update can replace the intended draft tag with untagged-*.
      tag=untagged-fixture
      name=$(jq -r .name "$db")
      for arg in "$@"; do
        if [[ $arg == tag_name=* ]]; then tag=${arg#tag_name=}; fi
        if [[ $arg == name=* ]]; then name=${arg#name=}; fi
      done
      jq --arg notes "${5#body=}" --arg tag "$tag" --arg name "$name" '.body=$notes | .tag_name=$tag | .name=$name' "$db" > "$db.new"
      mv "$db.new" "$db"
    fi ;;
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
draft() { bash "$root/ci/draft.sh" "$dir" >"$work/result" 2>&1; }
for MODE in sing-box full; do
  export MODE
  if [[ $MODE == full ]]; then sample=14-full; count=6; else sample=13-core; count=3; fi
  dir="$work/$MODE"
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
  FAIL_FILE=sing-box-linux-arm64-zxsec.gz
  if draft; then exit 1; fi
  jq -e '.draft and (.assets|length==2) and .assets[0].state=="uploaded" and .assets[1].state=="starter"' "$FAKE_DB" >/dev/null
  FAIL_FILE=''
  FAIL_ONCE=SHA256SUMS draft || { cat "$work/result"; exit 1; }
  test -e "$FAKE_DB.once"
  jq '.name="stale draft"' "$FAKE_DB" > "$work/stale"
  mv "$work/stale" "$FAKE_DB"
  draft
  jq -e --argjson n "$count" '.draft and (.assets|length==$n)' "$FAKE_DB" >/dev/null
  jq -e --arg version "$version" '(.name|contains("v"+$version) and endswith("Build 7") and test("[0-9]{4}\\.[0-9]{2}\\.[0-9]{2}"))
    and (.body|contains("修复无线初始化") and contains("SHA256SUMS") and contains("actions/runs/123"))' "$FAKE_DB" >/dev/null
  mkdir "$work/mismatch-$MODE"
  jq '.versions.sing_box.version="2.5.18"' "$dir/build-info.json" >"$work/mismatch-$MODE/build-info.json"
  if (cd "$work/mismatch-$MODE" && node "$root/ci/release-notes.cjs" "$work/source" <<<'[]' 2>/dev/null); then exit 1; fi
  if [[ $MODE == full ]]; then
    jq -e --arg range "/compare/$merge...$GITHUB_SHA" '(.name|startswith("ZWRT G7615AV5")) and
      (.body|contains("r42-") and contains("Trouvai11e") and contains("非商业") and
      contains("g7615av5-full-80") and contains($range) and (contains("合并候选版本")|not) and
      (contains("上一版本")|not))' "$FAKE_DB" >/dev/null
    (cd "$dir" && node "$root/ci/release-notes.cjs" "$work/source" \
      <<<'[{"tag_name":"g7615av5-full-85","draft":false,"prerelease":false,"published_at":"2026-12-31"}]') \
      | jq -e '.notes|contains("合并含额外变更") and contains("/compare/g7615av5-full-85...")' >/dev/null
    git tag g7615av5-full-90
    (cd "$dir" && node "$root/ci/release-notes.cjs" "$work/source" \
      <<<'[{"tag_name":"g7615av5-full-90","draft":false,"prerelease":false,"published_at":"2026-12-31"}]') \
      | jq -e '.notes|contains("没有新增提交")' >/dev/null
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
  echo "PASS $MODE starter recovery, retry, resume, duplicate, bad digest, published release"
done

# Reuse only the fake release API above for the complete candidate handoff.
cd "$root"
node tests/candidate.cjs "$work"
