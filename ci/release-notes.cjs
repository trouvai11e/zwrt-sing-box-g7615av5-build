'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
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

function previousBuild(tag) {
    if (releases.find(r => r.tag_name === tag)?.has_build_info === false) return;
    try {
        assert.ok(process.env.GH_TOKEN);
        const prior = JSON.parse(execFileSync('gh', ['release', 'download', tag, '--pattern',
            'build-info.json', '-O', '-', '--repo', repo], { timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] }));
        assert.equal(prior.mode, MODE);
        assert.equal(prior.target, info.target);
        stable(prior.versions.sing_box.version);
        for (const pin of [prior.versions.sing_box, prior.versions.zwrt]) assert.match(pin.commit, /^[0-9a-f]{40}$/);
        return prior;
    } catch {
        if (process.env.PUBLISH !== undefined) throw new Error('无法核验上一正式版上游版本。');
        console.error('无法读取上一正式版的上游版本记录。');
    }
}

function previousRelease() {
    const prefix = `g7615av5-${MODE}-`;
    let previous = 0;
    for (const r of releases) {
        if (r.draft !== false || r.prerelease !== false || !r.published_at || !r.tag_name.startsWith(prefix)) continue;
        const id = r.tag_name.slice(prefix.length);
        if (/^[1-9]\d{0,14}$/.test(id) && +id < +run && +id > previous) previous = +id;
    }
    return previous ? prefix + previous : undefined;
}

const tag = previousRelease();
const prior = tag && previousBuild(tag);
const previousVersions = prior?.versions;

function upstream(path, selector) {
    return execFileSync('gh', ['api', 'repos/' + path, '--jq', selector], {
        encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
}

function priority(subject) {
    if (/G7615AV5/i.test(subject)) return 0;
    if (/ZX279133/i.test(subject)) return 1;
    if (/\b(nnp|mt76|wed|hostapd|prism|sqm|pon|fttr)\b/i.test(subject)) return 2;
    return 3;
}

function highlights(source, range) {
    const isZWRT = source === 'fxfall/ZWRT';
    let messages;
    if (range) {
        messages = JSON.parse(upstream(source + '/compare/' + range,
            '[.commits[] | select(.parents | length < 2) | .commit.message | split("\\n")[0]]')).reverse();
    } else if (isZWRT) {
        messages = JSON.parse(upstream(source + '/commits/' + zwrt.commit, '[.commit.message | split("\\n")[0]]'));
    } else {
        messages = upstream(source + '/releases/tags/v' + version, '.body // ""')
            .split(/\r?\n/).filter(line => /^\s*[-*] /.test(line)).map(line => line.replace(/^\s*[-*] /, ''));
    }
    const subjects = messages.map(s => s.split(/\r?\n/, 1)[0]
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ').replaceAll('`', '｀').trim().slice(0, 180)).filter(Boolean);
    if (isZWRT) subjects.sort((a, b) => priority(a) - priority(b));
    return [...new Set(subjects)].slice(0, 8).map(s => '- `' + s + '`').join('\n');
}

function section({ name, source, current, before, label, oldLabel, summary }) {
    const heading = '## ' + name;
    if (before?.commit === current.commit && (name === 'ZWRT' || oldLabel === label)) {
        return heading + '\n\n版本未变，仍为 **' + label + '**。';
    }
    const range = before && before.commit + '...' + current.commit;
    const change = before ? '从 **' + oldLabel + '** 更新至 **' + label + '**。'
        : (tag ? '上版缺少可用的对比基线，当前为' : '首版采用') + ' **' + label + '**。';
    const url = 'https://github.com/' + source;
    const links = [];
    if (name === 'sing-box') links.push('[官方发布说明](' + url + '/releases/tag/v' + version + ')');
    if (range) links.push('[查看完整差异](' + url + '/compare/' + range + ')');
    else if (name === 'ZWRT') links.push('[查看上游提交](' + url + '/commit/' + current.commit + ')');
    let details = summary?.trim();
    if (!details) {
        try {
            details = highlights(source, range);
        } catch {
            console.error('无法读取 ' + name + ' 更新要点，保留上游链接。');
        }
    }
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
        name: 'ZWRT', source: 'fxfall/ZWRT', current: zwrt, before: previous,
        label: revision, oldLabel, summary: process.env.ZWRT_SUMMARY,
    }));
}
sections.push(section({
    name: 'sing-box', source: 'SagerNet/sing-box', current: sing_box, before: previousVersions?.sing_box,
    label: 'v' + version, oldLabel: previousVersions && 'v' + previousVersions.sing_box.version,
    summary: process.env.SING_BOX_SUMMARY,
}));
process.stdout.write(JSON.stringify({ title, notes: sections.join('\n\n'), previousVersions }));
