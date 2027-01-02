'use strict';

const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { stable } = require('./upstream.cjs');
const repo = 'trouvai11e/zwrt-sing-box-g7615av5-build';
const sources = { zwrt: 'fxfall/ZWRT', sing_box: 'SagerNet/sing-box' };

function previousBuild(releases, tag, mode, strict) {
    if (releases.find(r => r.tag_name === tag)?.has_build_info === false) return;
    try {
        assert.ok(process.env.GH_TOKEN);
        const prior = JSON.parse(execFileSync('gh', ['release', 'download', tag, '--pattern',
            'build-info.json', '-O', '-', '--repo', repo], { timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] }));
        assert.equal(prior.mode, mode);
        assert.equal(prior.target, 'zte_g7615av5');
        stable(prior.versions.sing_box.version);
        for (const pin of [prior.versions.sing_box, prior.versions.zwrt]) assert.match(pin.commit, /^[0-9a-f]{40}$/);
        return prior;
    } catch {
        if (strict) throw new Error('无法核验上一正式版上游版本。');
        console.error('无法读取上一正式版的上游版本记录。');
    }
}

function baseline(releases, mode, run, strict) {
    const prefix = `g7615av5-${mode}-`;
    let previous = 0;
    for (const r of releases) {
        if (r.draft !== false || r.prerelease !== false || !r.published_at || !r.tag_name.startsWith(prefix)) continue;
        const id = r.tag_name.slice(prefix.length);
        if (/^[1-9]\d{0,14}$/.test(id) && +id < +run && +id > previous) previous = +id;
    }
    const tag = previous ? prefix + previous : undefined;
    return { tag, prior: tag && previousBuild(releases, tag, mode, strict) };
}

function upstream(path, selector) {
    return execFileSync('gh', ['api', 'repos/' + path, '--jq', selector], {
        encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
}

function priority(subject) {
    if (/G7615AV5/i.test(subject)) return 0;
    if (/ZX279133/i.test(subject)) return 1;
    if (/\b(nnp|mt76|wed|hostapd|prism|sqm|pon|fttr)\b/i.test(subject)) return 2;
    return 3;
}

function changes(key, before, current) {
    const source = sources[key];
    let entries;
    if (before) {
        const range = before.commit + '...' + current.commit;
        entries = JSON.parse(upstream(source + '/compare/' + range,
            '[.commits[] | select(.parents | length < 2) | {sha,message:.commit.message}]')).reverse();
    } else if (key === 'zwrt') {
        entries = JSON.parse(upstream(source + '/commits/' + current.commit, '[{sha,message:.commit.message}]'));
    } else {
        const version = stable(current.version);
        entries = upstream(source + '/releases/tags/v' + version, '.body // ""')
            .split(/\r?\n/).filter(line => /^\s*[-*] /.test(line))
            .map(line => ({ message: line.replace(/^\s*[-*] /, ''), release: 'v' + version }));
    }
    const records = entries.map(({ sha, message, release }) => {
        const path = release ? 'releases/tag/' + release : 'commit/' + sha;
        if (release) assert.equal(release, 'v' + stable(current.version));
        else assert.match(sha, /^[0-9a-f]{40}$/);
        const subject = message.split(/\r?\n/, 1)[0].replace(/[\p{Cc}\p{Cf}]/gu, ' ').replaceAll('`', '｀').trim().slice(0, 180);
        return { subject, message, url: 'https://github.com/' + source + '/' + path };
    }).filter(row => row.subject);
    if (key === 'zwrt') records.sort((a, b) => priority(a.subject) - priority(b.subject));
    return records;
}

module.exports = { baseline, sources, changes };
