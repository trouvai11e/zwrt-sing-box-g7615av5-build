'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { check, discover, plan } = require('../ci/upstream.cjs');

const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const tag = 'refs/tags/v2.5.17';
const release = { tag_name: 'v2.5.17', draft: false, prerelease: false };
const direct = `${sha}\t${tag}\n`;
const head = `ref: refs/heads/new/default\tHEAD\n${other}\tHEAD\n`;

function github(info = release, refs = direct, branch = head) {
    return (program, args) => {
        if (program === 'gh') {
            assert.equal(args[1], 'graphql');
            assert.ok(args.includes('--paginate'));
            return [info].flat().map(row => JSON.stringify(row)).join('\n');
        }
        assert.equal(program, 'git');
        assert.equal(args[0], 'ls-remote');
        if (args.includes('https://github.com/fxfall/ZWRT.git')) return branch;
        assert.ok(args.includes('https://github.com/SagerNet/sing-box.git'));
        return refs;
    };
}

test('discover stable release and renamed default branch', () => {
    assert.deepEqual(discover(github()), {
        sing_box: { version: '2.5.17', commit: sha },
        zwrt: { branch: 'new/default', commit: other },
    });
});

test('use the peeled commit for annotated tags, never the tag object', () => {
    const annotated = github(release, `${other}\t${tag}\r\n${sha}\t${tag}^{}\r\n`);
    check('2.5.17', sha, annotated);
    assert.throws(() => check('2.5.17', other, annotated), /differ/);
    assert.throws(() => check('2.5.17', other, github()), /differ/);
});

test('reject drafts, prereleases, missing flags and malformed versions', () => {
    for (const update of [{ draft: true }, { prerelease: true }, { draft: undefined },
        { tag_name: 'v2.5.17-rc.1' }, { tag_name: '2.5.17' }, { tag_name: 'v02.5.17' }]) {
        assert.throws(() => discover(github({ ...release, ...update })), /stable/);
    }
});

test('refuse missing, ambiguous or unrelated refs and malformed commit IDs', () => {
    for (const refs of ['', direct + direct, direct.replace(tag, 'refs/tags/v2.5.18'),
        `${sha}\t${tag}^{}\n`, direct.slice(1)]) {
        assert.throws(() => discover(github(release, refs)), /tag|SHA/);
    }
    assert.throws(() => check('2.5.17', 'main', github()), /SHA/);
    assert.throws(() => discover(github(release, direct, `${sha}\tHEAD\n`)), /ZWRT/);
    assert.throws(() => discover(() => { throw new Error('offline'); }), /offline/);
});

test('select highest numeric stable across pages, including older maintenance releases', () => {
    const releases = ['v2.5.8', 'v3.0.0-rc.1', 'v2.5.17', 'v2.4.99'].map(tag_name => ({ ...release, tag_name }));
    releases.push({ ...release, tag_name: 'v3.0.0', prerelease: true });
    assert.equal(discover(github(releases)).sing_box.version, '2.5.17');
});

const lock = '[sing_box]\nversion = "2.5.17"\ncommit = "' + sha + '"\n\n[zwrt]\ncommit = "' + other + '"\n';
const extra = '[dashboard]\ncommit = "' + sha + '"\n[go]\nversion = "2.5.17"\n';
const previous = { sing_box: { version: '2.5.17', commit: sha }, zwrt: { commit: other } };
const next = 'c'.repeat(40);
const scheduled = { GITHUB_EVENT_NAME: 'schedule', MODE: 'full', SOURCE: 'latest' };
const manual = { ...scheduled, GITHUB_EVENT_NAME: 'workflow_dispatch' };

function updates(version, core, fw, relation = 'ahead') {
    const query = github({ ...release, tag_name: 'v' + version },
        core + '\trefs/tags/v' + version + '\n', head.replace(other, fw));
    return (program, args) => args[1].startsWith('repos/fxfall/ZWRT/compare/') ? relation : query(program, args);
}

test('schedule produces one exact lock for either or both updates and retries until success', () => {
    for (const core of [false, true]) for (const firmware of [false, true]) {
        const version = core ? '2.6.0' : '2.5.17';
        const sb = core ? next : sha;
        const zwrt = firmware ? next : other;
        const query = updates(version, sb, zwrt);
        const result = plan(scheduled, lock + extra, previous, query);
        assert.equal(result.build, core || firmware);
        assert.equal(result.lock, lock.replace('2.5.17', version).replace(sha, sb).replace(other, zwrt) + extra);
        assert.deepEqual(plan(scheduled, lock + extra, previous, query), result);
        const success = { sing_box: { version, commit: sb }, zwrt: { commit: zwrt } };
        assert.equal(plan(scheduled, lock + extra, success, query).build, false);
    }
});

test('initial and manual builds always run, pinned builds remain offline', () => {
    assert.equal(plan(scheduled, lock, undefined, github()).build, true);
    assert.equal(plan(manual, lock, previous, github()).build, true);
    assert.deepEqual(plan({ ...manual, SOURCE: 'pinned' }, lock, previous, assert.fail), { build: true, lock });
    assert.equal(plan({ ...manual, MODE: 'sing-box' }, lock, previous, github(release, direct, 'offline')).lock, lock);
});

test('never downgrade a successful core, accept tag moves or follow diverging ZWRT', () => {
    const newer = { ...previous, sing_box: { version: '2.6.0', commit: next } };
    const older = updates('2.5.17', sha, other);
    const query = (cmd, args) => args.includes('refs/tags/v2.6.0') ? next + '\trefs/tags/v2.6.0\n' : older(cmd, args);
    assert.equal(plan(scheduled, lock, newer, query).build, false);
    assert.throws(() => plan(scheduled, lock, previous, updates('2.5.17', next, other)), /tag/);
    assert.throws(() => plan(scheduled, lock, previous, updates('2.5.17', sha, next, 'diverged')), /ZWRT/);
    assert.throws(() => plan(scheduled, lock.replace('[zwrt]', '[other]'), previous, github()));
});

test('reject incomplete locks and disallowed scheduled inputs', () => {
    for (const config of [{ MODE: 'sing-box' }, { GITHUB_EVENT_NAME: 'push' }, { SOURCE: 'pinned' }])
        assert.throws(() => plan({ ...scheduled, ...config }, lock, previous, github()));
    for (const bad of [lock + lock, lock.replace(sha, 'broken'), lock.replace('commit', 'other')])
        assert.throws(() => plan(scheduled, bad, previous, github()));
});
