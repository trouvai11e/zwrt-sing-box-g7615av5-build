'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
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

test('ignore older latest releases but reject a moved tag at the locked version', () => {
    assert.equal(proposal('sing-box', base, lock, { ...target, version: '1.8.12' }), null);
    assert.throws(() => proposal('sing-box', base, lock, { ...target, version: '1.9.9' }), /tag moved/);
});

test('reject prereleases, malformed pins and unknown components', () => {
    for (const version of ['2.0.0-rc.1', '1.10.0\n']) {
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
        if (path.startsWith('/pulls?state=all&head=')) {
            assert.equal(path, '/pulls?state=all&head=' + encodeURIComponent('trouvai11e:' + branch) + '&per_page=1');
            return state.linked || [];
        }
        if (path.startsWith('/pulls?state=all&')) {
            assert.ok(path.includes(encodeURIComponent('trouvai11e:' + branch)));
            return state.prior;
        }
        if (path === '/git/commits/' + base) return { tree: { sha: '6'.repeat(40) } };
        if (path === '/git/commits/' + head) return { parents: [{ sha: base }], tree: { sha: state.tree } };
        if (path === '/git/matching-refs/heads/' + branch) return state.refs;
        if (path === '/git/ref/heads/' + branch) {
            if (state.late) state.pulls.push(state.late);
            return { object: { sha: state.branchHead } };
        }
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
            if (state.competing) state.pulls.push(state.competing);
            return { sha: head };
        }
        if (path === '/git/refs') {
            assert.deepEqual(body, { ref: 'refs/heads/' + branch, sha: head });
            const ref = { ref: body.ref, object: { sha: head } };
            state.refs.push(ref);
            if (state.advanceOnCreate) state.tip = head;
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
    function rollback(ref, expected) {
        assert.equal(ref, 'refs/heads/' + branch);
        assert.equal(expected, head);
        state.writes.push('rollback');
        assert.equal(state.branchHead, expected, 'stale lease');
        state.refs.pop();
    }
    return { state, get, submit: () => open(plan, get, create, rollback) };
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

test('a competing PR during commit preparation prevents orphan branch creation', () => {
    const { state, submit } = fixture(sb);
    state.competing = { number: 10, head: { ref: 'upgrade/sing-box-other', repo: { full_name: repo } } };
    assert.match(submit().message, /#10/);
    assert.deepEqual(state.refs, []);
    assert.deepEqual(state.writes, ['/git/trees', '/git/commits']);
});

test('roll back only our new, unclaimed ref on a late conflict', () => {
    const { state, submit } = fixture(zw);
    state.late = { number: 11, head: { ref: 'upgrade/zwrt-other', repo: { full_name: repo } } };
    assert.match(submit().message, /#11/);
    assert.deepEqual(state.writes, ['/git/trees', '/git/commits', '/git/refs', 'rollback']);
    assert.deepEqual(state.refs, []);
});

test('main advancing after ref creation rolls back only an unclaimed ref', () => {
    for (const linked of [[], [{ number: 11 }]]) {
        const { state, submit } = fixture(zw);
        state.advanceOnCreate = true;
        state.linked = linked;
        assert.match(submit().message, /main 已前移/);
        const writes = ['/git/trees', '/git/commits', '/git/refs'];
        if (!linked.length) writes.push('rollback');
        assert.deepEqual(state.writes, writes);
        assert.equal(state.refs.length, linked.length);
    }
});

test('never remove a branch associated with another PR or recovered from a previous run', () => {
    const { state, submit } = fixture(zw);
    state.late = { number: 11, head: { ref: zw.branch, repo: { full_name: repo } } };
    state.linked = [state.late];
    assert.ok(submit().message.includes(zw.branch));
    state.pulls.pop();
    state.linked = [];
    state.late = { number: 12, head: { ref: 'upgrade/zwrt-other', repo: { full_name: repo } } };
    assert.ok(submit().message.includes(zw.branch));
    assert.deepEqual(state.writes, ['/git/trees', '/git/commits', '/git/refs', '/git/trees']);
    state.pulls.pop();
    state.late = null;
    assert.equal(submit().head, head);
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

test('recheck the discovered target and ZWRT ancestry before opening a PR', t => {
    mkdirSync('tmp', { recursive: true });
    const bin = mkdtempSync(process.cwd() + '/tmp/upstream-');
    t.after(() => rmSync(bin, { recursive: true }));
    writeFileSync(bin + '/git', `#!/bin/sh
case "$1" in
    rev-parse) echo "$GITHUB_SHA" ;;
    show) printf '%s' "$LOCK" ;;
    ls-remote)
        if [ "$COMPONENT" = zwrt ]; then
            printf 'ref: refs/heads/main\\tHEAD\\n%s\\tHEAD\\n' "$TIP"
        else
            printf '%s\\trefs/tags/v1.10.0\\n' "$TIP"
        fi ;;
    *) exit 1 ;;
esac`, { mode: 0o755 });
    writeFileSync(bin + '/gh', `#!/bin/sh
case "$2" in
    repos/SagerNet/sing-box/releases/latest) echo '{"tag_name":"v1.10.0","prerelease":false,"draft":false}' ;;
    repos/fxfall/ZWRT/compare/*) echo "$HISTORY" ;;
    */git/ref/heads/main) printf '{"object":{"sha":"%s"}}' "$GITHUB_SHA" ;;
    */pulls\\?state=open*) printf '[{"number":7,"head":{"repo":{"full_name":"%s"},"ref":"upgrade/%s-test"}}]' "$GITHUB_REPOSITORY" "$COMPONENT" ;;
    *) exit 1 ;;
esac`, { mode: 0o755 });
    for (const component of ['sing-box', 'zwrt']) {
        const planned = component === 'sing-box' ? target : { commit: '5'.repeat(40) };
        const env = {
            PATH: bin, GITHUB_SHA: base, GITHUB_REPOSITORY: repo,
            GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ATTEMPT: '1',
            GITHUB_STEP_SUMMARY: bin + '/summary', COMPONENT: component, LOCK: lock,
            TARGET: JSON.stringify(planned), TIP: planned.commit, HISTORY: 'ahead',
        };
        const run = overrides => spawnSync(process.execPath, ['ci/updates.cjs', 'open'], { env: { ...env, ...overrides } });
        assert.equal(run().status, 0);
        assert.notEqual(run({ TIP: head }).status, 0, component + ' target moved');
        assert.notEqual(run({ GITHUB_RUN_ATTEMPT: '2' }).status, 0, 'repeated proposal');
        if (component === 'zwrt') assert.notEqual(run({ HISTORY: 'diverged' }).status, 0, 'divergence');
    }
});
