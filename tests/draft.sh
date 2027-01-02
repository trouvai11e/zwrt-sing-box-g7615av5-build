#!/usr/bin/env bash
set -euo pipefail
root=$(pwd)
mkdir -p tmp
work=$(mktemp -d "$root/tmp/draft.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export GITHUB_RUN_ID=123 GITHUB_REPOSITORY=trouvai11e/zwrt-sing-box-g7615av5-build
unset GH_TOKEN GITHUB_TOKEN PUBLISH ZWRT_SUMMARY SING_BOX_SUMMARY RELEASE_SUMMARIES FAIL_COMPARE
git init -q -b main "$work/source"
cd "$work/source"
git config user.name Fixture
git config user.email test@example.invalid
git commit --no-gpg-sign -q --allow-empty -m 'docs: local build change'
GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_SHA
cat > "$work/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == release ]]; then
  [[ $2 == download && $3 == g7615av5-full-* && $4 == --pattern && $5 == build-info.json ]]
  [[ $6 == -O && $7 == - && $8 == --repo && $9 == "$GITHUB_REPOSITORY" ]]
  case "$3" in
    g7615av5-full-80|g7615av5-full-95) ;;
    g7615av5-full-90) cat build-info.json; exit ;;
    *) exit 1 ;;
  esac
  jq -n --arg prior "$3" '
    {mode:"full",target:"zte_g7615av5",zwrt_revision:"r41-bbbbbbbbbb",versions:{
      sing_box:{commit:("a"*40),version:"2.5.16"},
      zwrt:{commit:(if $prior=="g7615av5-full-95" then "](malformed)" else "b"*40 end)}}}'
  exit
fi
[[ $1 == api ]]
shift
db=${FAKE_DB:-}
url="repos/$GITHUB_REPOSITORY/releases"
case "$1" in
  "repos/$GITHUB_REPOSITORY")
    jq -n --arg visibility "${VISIBILITY:-public}" '{id:1519429700,owner:{type:"User",id:129175235},visibility:$visibility}' ;;
  repos/fxfall/ZWRT/compare/*)
    [[ $1 =~ /b{40}\.\.\.d{40}$ && $2 == --jq && ${FAIL_COMPARE:-} != zwrt ]]
    jq -n '["fix G7615AV5 LED","wireless 1","wireless 2","wireless 3","wireless 4",
            "wireless 5","wireless 6","wireless 7","wireless 8","fix ZX279133 clock"] |
           to_entries | map({sha:((.key|tostring)*40),message:.value})' ;;
  repos/SagerNet/sing-box/compare/*)
    [[ $1 =~ /a{40}\.\.\.c{40}$ && $2 == --jq ]]
    jq -n '[{sha:("c"*40),message:"fix: `dns` cache\nignored details"}]' ;;
  repos/fxfall/ZWRT/commits/*)
    [[ $1 =~ /d{40}$ && $2 == --jq ]]
    jq -n '[{sha:("d"*40),message:"initial firmware support"}]' ;;
  repos/SagerNet/sing-box/releases/tags/v2.5.17)
    [[ $2 == --jq ]]
    echo '- Official resolver update' ;;
  "$url?per_page=100&page=1")
    if [[ ${SAME_VERSIONS:-} == true ]]; then
      echo '[{"tag_name":"g7615av5-full-90","draft":false,"prerelease":false,"published_at":"2026-12-31"}]'
      exit
    fi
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
  if [[ $MODE == full ]]; then sample=14-full; else sample=13-core; fi
  dir="$work/source/tmp/release"
  cp -r "$root/spec/cases/$sample.in/out" "$dir"
  version=2.5.17
  jq --arg sha "$GITHUB_SHA" --arg version "$version" '
    .commit=$sha | .sing_box_version=($version+"-zxsec-"+$sha[:12]) |
    .versions={sing_box:{commit:("c"*40),version:$version},zwrt:{commit:("d"*40)},dashboard:{commit:$sha},
               go:{version:"1.26.12"},zig:{version:"0.14.1"}} |
    if .mode=="full" then .zwrt_release="25.12-SNAPSHOT" | .zwrt_revision=("r42-"+.versions.zwrt.commit[:10]) else . end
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
  jq -e --arg failed "$FAIL_FILE" '.draft and
    any(.assets[]; .name==$failed and .state=="starter") and
    any(.assets[]; .name=="build-info.json" and .state=="uploaded")' "$FAKE_DB" >/dev/null
  saved=$(jq '.assets[] | select(.name=="build-info.json").id' "$FAKE_DB")
  FAIL_FILE=''
  FAIL_ONCE=SHA256SUMS GITHUB_RUN_ATTEMPT=2 draft || { cat "$work/log"; exit 1; }
  test -e "$FAKE_DB.once"
  jq '.name="stale draft"' "$FAKE_DB" > "$work/stale"
  mv "$work/stale" "$FAKE_DB"
  started=$(TZ=Asia/Shanghai date +%Y.%m.%d)
  GITHUB_RUN_ATTEMPT=3 draft
  day=$(TZ=Asia/Shanghai date +%Y.%m.%d)
  jq -e --arg tag "g7615av5-$MODE-123" --argjson saved "$saved" --slurpfile state "$FAKE_DB" '
    .release_id==42 and .tag==$tag and .build_run_id=="123" and .build_attempt=="3" and .artifact_id=="99" and
    .asset_ids["build-info.json"]==$saved and (.asset_ids|keys)==(.files|keys) and
    .asset_ids==($state[0].assets|map({key:.name,value:.id})|from_entries) and
    ($state[0].draft and all($state[0].assets[]; .state=="uploaded"))' "$work/result" >/dev/null
  jq -e --arg started "$started" --arg day "$day" --arg mode "$MODE" --arg version "$version" '
    (.name | contains("sing-box v"+$version) and contains("ZXSEC") and
      (contains($started) or contains($day)) and
      (if $mode=="full" then contains("G7615AV5") and contains("r42") else contains("Linux ARM64") end))
    and (.body|test("local build change|SHA256SUMS|actions/runs|sysupgrade.bin|build-info.json")|not)' "$FAKE_DB" >/dev/null
  mkdir "$work/mismatch-$MODE"
  jq '.versions.sing_box.version="2.5.18"' "$dir/build-info.json" >"$work/mismatch-$MODE/build-info.json"
  if (cd "$work/mismatch-$MODE" && node "$root/ci/release-notes.cjs" "$work/source" <<<'[]' 2>/dev/null); then exit 1; fi
  if [[ $MODE == full ]]; then
    zwrt=$(jq -nr '"https://github.com/fxfall/ZWRT/compare/"+("b"*40)+"..."+("d"*40)')
    core=$(jq -nr '"https://github.com/SagerNet/sing-box/compare/"+("a"*40)+"..."+("c"*40)')
    jq -e --arg zwrt "$zwrt" --arg core "$core" '.body |
      (split("sing-box") |
        (.[0] | contains($zwrt) and contains("r41") and contains("r42") and
                contains("fix G7615AV5 LED") and contains("fix ZX279133 clock") and
                index("fix G7615AV5") < index("wireless") and index("fix ZX279133") < index("wireless") and
                ([scan("wireless [0-9]")]|length==6)) and
        (.[1:]|join("sing-box") | contains($core) and contains("v2.5.16") and contains("v2.5.17") and
                contains("dns") and (test("ignored details|`dns`")|not)))' "$FAKE_DB" >/dev/null
    notes() {
      jq -nc --arg tag "g7615av5-full-$1" '[{tag_name:$tag,draft:false,prerelease:false,published_at:"2026-12-31"}]' |
        (cd "$dir" && node "$root/ci/release-notes.cjs" "$work/source")
    }
    mkdir ci
    cat >ci/copilot-summary.sh <<'MODEL'
set -eu
cat >tmp/prompt
echo '{"type":"assistant.message","data":{"content":"{\"zwrt\":[{\"topic\":\"指示灯\",\"text\":\"新增双色电源灯。\",\"refs\":[\"Z1\"]}],\"sing_box\":[{\"topic\":\"DNS\",\"text\":\"修复缓存。\",\"refs\":[\"S1\"]}]}"}}'
MODEL
    printf '%s' "$LOCK" | base64 -d > versions.toml
    cp "$dir/build-info.json" .
    if VISIBILITY=private GITHUB_OUTPUT=private node "$root/ci/release.cjs" summarize 2>/dev/null; then exit 1; fi
    SAME_VERSIONS=true GITHUB_OUTPUT=same node "$root/ci/release.cjs" summarize
    [[ $(cat same) == 'summaries={}' && ! -e tmp/prompt ]]
    GITHUB_OUTPUT=combined node "$root/ci/release.cjs" summarize
    grep -q 'fix G7615AV5 LED' tmp/prompt
    grep -q 'dns' tmp/prompt
    RELEASE_SUMMARIES="$(cut -d= -f2- combined)" draft
    jq -e '.summaries | (.zwrt.from==("b"*40) and .zwrt.to==("d"*40)) and
      (.sing_box.from==("a"*40) and .sing_box.to==("c"*40))' "$work/result" >/dev/null
    jq -e '.body | contains("新增双色电源灯") and contains("修复缓存") and
      contains("[Z1](https://github.com/fxfall/ZWRT/commit/") and
      contains("[S1](https://github.com/SagerNet/sing-box/commit/")' "$FAKE_DB" >/dev/null
    cached=$(jq -nc '{
      zwrt:{from:("b"*40),to:("d"*40),details:"- 改进指示灯"},
      sing_box:{from:("a"*40),to:("c"*40),details:"- 修复 DNS 缓存"}}')
    RELEASE_SUMMARIES="$cached" GITHUB_RUN_ATTEMPT=4 draft
    jq -e --argjson cached "$cached" '.summaries==$cached' "$work/result" >/dev/null
    jq -e '.body | contains("改进指示灯") and contains("修复 DNS 缓存") and
      (test("wireless|`fix:")|not)' "$FAKE_DB" >/dev/null
    RELEASE_SUMMARIES="$cached" ZWRT_SUMMARY="手填无线说明" notes 80 |
      jq -e '.notes | contains("手填无线说明") and contains("修复 DNS 缓存") and
        (contains("改进指示灯")|not)' >/dev/null
    RELEASE_SUMMARIES="$(jq -c '.zwrt.from=("e"*40)' <<<"$cached")" notes 80 |
      jq -e '.notes | contains("fix G7615AV5 LED") and contains("修复 DNS 缓存") and
        (contains("改进指示灯")|not)' >/dev/null
    RELEASE_SUMMARIES="$(jq -c '.sing_box.to=("f"*40)' <<<"$cached")" notes 80 |
      jq -e '.notes | contains("改进指示灯") and contains("dns") and
        (contains("修复 DNS 缓存")|not)' >/dev/null
    RELEASE_SUMMARIES='{' notes 80 |
      jq -e '.notes | contains("fix G7615AV5 LED") and contains("dns")' >/dev/null
    ZWRT_SUMMARY="无线兼容性更新" SING_BOX_SUMMARY="解析器更新" notes 80 |
      jq -e --arg zwrt "$zwrt" --arg core "$core" '.notes |
        (test("wireless|fix G7615AV5|dns")|not) and (split("## sing-box") |
          (.[0]|contains($zwrt) and contains("无线兼容性更新")) and
          (.[1]|contains($core) and contains("解析器更新")))' >/dev/null
    FAIL_COMPARE=zwrt PUBLISH=false notes 80 |
      jq -e --arg zwrt "$zwrt" '.notes | contains($zwrt) and (contains("fix G7615AV5")|not) and contains("dns")' >/dev/null
    RELEASE_SUMMARIES="$cached" SING_BOX_SUMMARY="手填说明" notes 90 |
      jq -e '.summaries=={} and (.notes | contains("r42") and contains("v2.5.17") and
        (test("/compare/|改进指示灯|修复 DNS 缓存|手填说明")|not))' >/dev/null
    notes 95 | jq -e '.previousVersions==null and (.notes|contains("malformed")|not)' >/dev/null
    if PUBLISH=true notes 95 2>/dev/null; then exit 1; fi
    (cd "$dir" && node "$root/ci/release-notes.cjs" "$work/source" <<<'[]') |
      jq -e '.previousVersions==null and (.notes | contains("initial firmware support") and contains("Official resolver update"))' >/dev/null
    prior='[{"tag_name":"g7615av5-full-85","draft":false,"prerelease":false,"published_at":"2026-12-31"}]'
    if (cd "$dir" && PUBLISH=false node "$root/ci/release-notes.cjs" "$work/source" <<<"$prior" 2>/dev/null); then exit 1; fi
    jq '.[0].has_build_info=false' <<<"$prior" |
      (cd "$dir" && PUBLISH=true node "$root/ci/release-notes.cjs" "$work/source") | jq -e '.previousVersions==null' >/dev/null
    mkdir "$work/invalid"
    jq '.zwrt_revision=("r0-"+.versions.zwrt.commit[:10])' "$dir/build-info.json" >"$work/invalid/build-info.json"
    if (cd "$work/invalid" && node "$root/ci/release-notes.cjs" "$work/source" <<<'[]' 2>/dev/null); then exit 1; fi
  else
    jq -e '.body | contains("v2.5.17") and
      contains("Official resolver update") and (test("ZWRT|initial firmware support|/compare/")|not)' "$FAKE_DB" >/dev/null
  fi
  jq '.assets[0].digest=("sha256:"+("0"*64))' "$FAKE_DB" > "$work/bad"
  if FAKE_DB="$work/bad" draft; then exit 1; fi
  jq '.draft=false | .published_at="2026-12-31"' "$FAKE_DB" > "$work/published"
  if FAKE_DB="$work/published" draft; then exit 1; fi
  mv "$dir" "$work/$MODE"
  echo "PASS $MODE starter recovery, retry, resume, duplicate, bad digest, published release"
done
