'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { previous, verifyPrevious } = require('../ci/upstream.cjs');

const artifact = { id: 42, name: 'build-record', workflow_run: { id: 24 }, expired: false };
const run = { id: 24, run_attempt: 2, head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'success', path: '.github/workflows/build.yml',
    event: 'schedule', head_branch: 'main', head_repository: { full_name: 'trouvai11e/zwrt-sing-box-g7615av5-build' } };

test('only successful trusted full builds supply a previous lock', () => {
    function find(change) {
        return previous(path => {
            if (path.startsWith('/actions/artifacts?')) return { artifacts: [artifact] };
            if (path === '/actions/runs/24') return { ...run, ...change };
            assert.ok(path.startsWith('/releases?'));
            return [];
        });
    }
    const expected = { run: 24, artifact: 42, attempt: 2, sha: run.head_sha };
    assert.deepEqual(find({}), expected);
    assert.deepEqual(find({ event: 'workflow_dispatch' }), expected);
    for (const change of [{ status: 'in_progress' }, { conclusion: 'failure' }, { head_branch: 'other' },
        { head_repository: { full_name: 'fork/foo' } }, { path: 'other.yml' }, { event: 'pull_request' }]) {
        assert.equal(find(change), undefined);
    }
    assert.throws(() => previous(() => { throw Error('network'); }), /network/);
});

test('expired records fall back only to published firmware metadata with a digest', () => {
    const asset = { name: 'build-info.json', id: 11, digest: 'sha256:' + 'f'.repeat(64) };
    const release = { draft: false, prerelease: false, tag_name: 'g7615av5-full-19', assets: [asset] };
    const excluded = { ...release, assets: [{ ...asset, id: 99 }] };
    const result = previous(path => {
        if (path.startsWith('/actions/artifacts?')) return { artifacts: [{ ...artifact, expired: true }] };
        assert.ok(path.startsWith('/releases?'));
        return [
            { ...excluded, draft: true }, { ...excluded, prerelease: true },
            { ...excluded, tag_name: 'g7615av5-sing-box-20' },
            { ...release, assets: [{ ...asset, id: 99, name: 'unrelated.json' }] },
            { ...release, assets: [{ ...asset, digest: null }] }, release,
        ];
    });
    assert.deepEqual(result, { asset: 11, digest: asset.digest });
});

test('the previous lock belongs to that full latest run and attempt', () => {
    const origin = { run: 24, attempt: 2, sha: run.head_sha };
    const record = { schema: 1, mode: 'full', source: 'latest', build_run_id: '24', build_attempt: '2', commit: run.head_sha };
    verifyPrevious(record, origin);
    for (const change of [{ mode: 'sing-box' }, { source: 'pinned' }, { build_run_id: '21' },
        { build_attempt: '1' }, { commit: 'other' }, { schema: 2 }]) {
        assert.throws(() => verifyPrevious({ ...record, ...change }, origin));
    }
});
