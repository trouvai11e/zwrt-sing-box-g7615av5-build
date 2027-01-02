'use strict';

const fs = require('node:fs');
const { baseline, sources, changes } = require('./release-sources.cjs');
const assert = require('node:assert/strict');
const { stable } = require('./upstream.cjs');
const { MODE, GITHUB_SHA: sha, GITHUB_RUN_ID: run, GITHUB_REPOSITORY: repo } = process.env;
const full = MODE === 'full';
const info = JSON.parse(fs.readFileSync('build-info.json', 'utf8'));
const releases = JSON.parse(fs.readFileSync(0, 'utf8'));
const { sing_box, zwrt, dashboard, go, zig } = info.versions;

assert.equal(repo, 'trouvai11e/zwrt-sing-box-g7615av5-build');
assert.equal(info.commit, sha);
assert.equal(info.mode, MODE);
assert.equal(info.target, 'zte_g7615av5');
const version = stable(sing_box.version);
assert.equal(info.sing_box_version, `${version}-zxsec-${sha.slice(0, 12)}`);
for (const src of [sing_box, zwrt, dashboard]) assert.match(src.commit, /^[0-9a-f]{40}$/);
for (const tool of [go, zig]) assert.match(tool.version, /^\d+\.\d+\.\d+$/);
if (full) {
    assert.match(info.zwrt_release, /^[a-zA-Z0-9.+_-]+$/);
    assert.match(info.zwrt_revision, /^r[1-9]\d*-[0-9a-f]{10,40}$/);
    assert.ok(zwrt.commit.startsWith(info.zwrt_revision.split('-')[1]));
}

const { tag, prior } = baseline(releases, MODE, run, process.env.PUBLISH !== undefined);
const previousVersions = prior?.versions;
const summaries = {};
let cached;
try {
    cached = JSON.parse(process.env.RELEASE_SUMMARIES || '{}');
} catch {
    console.error('摘要格式无效，改用上游记录。');
}

function section({ key, name, current, before, label, oldLabel, summary }) {
    const heading = '## ' + name;
    if (before?.commit === current.commit && (name === 'ZWRT' || oldLabel === label)) {
        return heading + '\n\n版本未变，仍为 **' + label + '**。';
    }
    const range = before && before.commit + '...' + current.commit;
    const change = before ? '从 **' + oldLabel + '** 更新至 **' + label + '**。'
        : (tag ? '上版缺少可用的对比基线，当前为' : '首版采用') + ' **' + label + '**。';
    const url = 'https://github.com/' + sources[key];
    const links = [];
    if (name === 'sing-box') links.push('[官方发布说明](' + url + '/releases/tag/v' + version + ')');
    if (range) links.push('[查看完整差异](' + url + '/compare/' + range + ')');
    else if (name === 'ZWRT') links.push('[查看上游提交](' + url + '/commit/' + current.commit + ')');
    const from = before?.commit ?? null;
    const saved = cached?.[key];
    let details = summary?.trim() || undefined;
    if (!details && saved?.from === from && saved.to === current.commit &&
        typeof saved.details === 'string' && saved.details.length <= 16000) {
        details = saved.details;
    }
    if (details === undefined) {
        try {
            const subjects = changes(key, before, current).map(row => row.subject);
            details = [...new Set(subjects)].slice(0, 8).map(s => '- `' + s + '`').join('\n');
        } catch {
            console.error('无法读取 ' + name + ' 更新要点，保留上游链接。');
        }
    }
    summaries[key] = { from, to: current.commit, details: details || '' };
    return [heading, change, details, links.join(' · ')].filter(Boolean).join('\n\n');
}

const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
    .format(new Date()).replaceAll('-', '.');
const revision = full && info.zwrt_revision.split('-')[0];
const title = full
    ? `ZWRT G7615AV5 · ${revision} · sing-box v${version} ZXSEC · ${date}`
    : `sing-box v${version} ZXSEC · Linux ARM64 · ${date}`;
const sections = [];
if (full) {
    const previous = previousVersions?.zwrt;
    const oldRevision = /^r[1-9]\d*-([0-9a-f]{10,40})$/.exec(prior?.zwrt_revision);
    const oldLabel = oldRevision && previous.commit.startsWith(oldRevision[1])
        ? prior.zwrt_revision.split('-')[0] : previous?.commit.slice(0, 12);
    sections.push(section({
        key: 'zwrt', name: 'ZWRT', current: zwrt, before: previous,
        label: revision, oldLabel, summary: process.env.ZWRT_SUMMARY,
    }));
}
sections.push(section({
    key: 'sing_box', name: 'sing-box', current: sing_box, before: previousVersions?.sing_box,
    label: 'v' + version, oldLabel: previousVersions && 'v' + previousVersions.sing_box.version,
    summary: process.env.SING_BOX_SUMMARY,
}));
process.stdout.write(JSON.stringify({ title, notes: sections.join('\n\n'), previousVersions, summaries }));
