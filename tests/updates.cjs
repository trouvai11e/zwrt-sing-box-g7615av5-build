'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { repo, upgrade } = require('../ci/candidate.cjs');
const { proposal, available, open } = require('../ci/updates.cjs');

const base = '1'.repeat(40);
const head = '2'.repeat(40);
const tree = '3'.repeat(40);
const lock = readFileSync('versions.toml', 'utf8').replace(/version = "[^"]+"/, 'version = "1.9.9"');
const target = { commit: '4'.repeat(40), version: '1.10.0' };
const sb = proposal('sing-box', base, lock, target);
const zw = proposal('zwrt', base, lock, { commit: '5'.repeat(40) });

test('two independent single-section upgrades satisfy the candidate gate', () => {
    assert.equal(upgrade(lock, sb.content, 'sing-box').component, 'sing-box');
    assert.equal(upgrade(lock, zw.content, 'full').component, 'zwrt');
    assert.match(sb.body, /SagerNet\/sing-box\/compare\//);
    assert.match(zw.body, /fxfall\/ZWRT\/compare\//);
    assert.match(sb.branch, /^upgrade\/sing-box-/);
    assert.match(zw.branch, /^upgrade\/zwrt-/);
    assert.equal(proposal('sing-box', base, lock, sb.old), null);
    assert.equal(proposal('zwrt', base, lock, zw.old), null);
});

test('reject tag moves, downgrades, prereleases, malformed pins and unknown components', () => {
    for (const version of ['1.9.9', '1.8.12', '2.0.0-rc.1', '1.10.0\n']) {
        assert.throws(() => proposal('sing-box', base, lock, { ...target, version }));
    }
    assert.throws(() => proposal('zwrt', base, lock, { commit: 'deadbeef' }));
    assert.throws(() => proposal('both', base, lock, target));
    assert.throws(() => proposal('sing-box', base, lock.replace('[sing_box]', '[other]'), target));
});

function fixture(plan) {
    const state = { writes: [], tip: base, pulls: [], prior: [], refs: [], tree, branchHead: head };
    const branch = plan.branch;
    function get(path) {
        if (path === '/git/ref/heads/main') return { object: { sha: state.tip } };
        if (path.startsWith('/pulls?state=open&')) return state.pulls;
        if (path.startsWith('/pulls?state=all&')) {
            assert.ok(path.includes(encodeURIComponent('trouvai11e:' + branch)));
            return state.prior;
        }
        if (path === '/git/commits/' + base) return { tree: { sha: '6'.repeat(40) } };
        if (path === '/git/commits/' + head) return { parents: [{ sha: base }], tree: { sha: state.tree } };
        if (path === '/git/matching-refs/heads/' + branch) return state.refs;
        if (path === '/git/ref/heads/' + branch) return { object: { sha: state.branchHead } };
        throw new Error(path);
    }
    function create(path, body) {
        state.writes.push(path);
        if (path === '/git/trees') {
            assert.deepEqual(body.tree, [{ path: 'versions.toml', mode: '100644', type: 'blob', content: plan.content }]);
            assert.equal(body.base_tree, '6'.repeat(40));
            return { sha: tree };
        }
        if (path === '/git/commits') {
            assert.deepEqual(body.parents, [base]);
            assert.equal(body.tree, tree);
            return { sha: head };
        }
        if (path === '/git/refs') {
            assert.deepEqual(body, { ref: 'refs/heads/' + branch, sha: head });
            const ref = { ref: body.ref, object: { sha: head } };
            state.refs.push(ref);
            return ref;
        }
        assert.equal(path, '/pulls');
        assert.equal(body.base, 'main');
        assert.equal(body.head, branch);
        if (state.interrupt) throw new Error('PR creation interrupted');
        const pr = { number: 12, head: { ref: branch, sha: head, repo: { full_name: repo } }, base: { sha: base } };
        state.pulls.push(pr);
        return pr;
    }
    return { state, get, submit: () => open(plan, get, create) };
}

test('preview is read-only, create exactly once, never rewrite or merge', () => {
    for (const plan of [sb, zw]) {
        const { state, get, submit } = fixture(plan);
        assert.equal(available(plan, get), '');
        assert.deepEqual(state.writes, []);
        assert.equal(submit().head, head);
        assert.match(submit().message, /#12/);
        assert.deepEqual(state.writes, ['/git/trees', '/git/commits', '/git/refs', '/pulls']);
    }
});

test('preserve open reviews and closed decisions, ignoring forks and unrelated upgrades', () => {
    const { state, get, submit } = fixture(zw);
    const review = (ref, name = repo) => ({ number: 8, head: { ref, repo: { full_name: name } } });
    state.pulls.push(review(sb.branch), review(zw.branch, 'someone/fork'));
    assert.equal(available(zw, get), '');
    state.pulls.push(review('upgrade/zwrt-manual'));
    assert.match(submit().message, /#8/);
    state.pulls.pop();
    state.prior.push({ number: 3 });
    assert.match(submit().message, /#3/);
    assert.deepEqual(state.writes, []);
});

test('only resume an orphan branch with the exact expected parent and tree', () => {
    const { state, submit } = fixture(sb);
    state.interrupt = true;
    assert.throws(submit, /interrupted/);
    state.interrupt = false;
    state.tree = base;
    assert.throws(submit, /different content/);
    state.tree = tree;
    assert.equal(submit().head, head);
    assert.equal(state.writes.filter(path => path === '/git/refs').length, 1);
});

test('refuse stale main and changes to a prepared branch', () => {
    const { state, submit } = fixture(zw);
    state.tip = head;
    assert.throws(submit, /main advanced/);
    assert.deepEqual(state.writes, []);
    state.tip = base;
    state.branchHead = base;
    assert.throws(submit, /branch moved/);
    assert.ok(!state.writes.includes('/pulls'));
});
