'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { check, discover } = require('../ci/upstream.cjs');

const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const tag = 'refs/tags/v2.5.17';
const release = { tag_name: 'v2.5.17', draft: false, prerelease: false };
const direct = `${sha}\t${tag}\n`;
const head = `ref: refs/heads/new/default\tHEAD\n${other}\tHEAD\n`;

function github(info = release, refs = direct, branch = head) {
    return (program, args) => {
        if (program === 'gh') {
            assert.deepEqual(args, ['api', 'repos/SagerNet/sing-box/releases/latest']);
            return JSON.stringify(info);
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
