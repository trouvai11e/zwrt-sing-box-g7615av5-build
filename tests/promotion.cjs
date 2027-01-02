'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { promote, select } = require('../ci/promote.cjs');

module.exports = function exercise({ git, env, api, run, pr, report, release }) {
    const full = report.mode === 'full';
    const head = pr.head.sha;
    const base = env.GITHUB_SHA;
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
        'merge', '--no-ff', '--no-gpg-sign', '-qm', 'test: merge', head);
    const main = git('rev-parse', 'HEAD');
    const merged = { ...pr, merged: true, state: 'closed', merge_commit_sha: main };
    fs.mkdirSync('tmp/receipt');
    const receipt = 'tmp/receipt/validation-report.json';
    fs.copyFileSync('tmp/validation-report.json', receipt);
    const build = {
        id: 123, head_sha: base, head_repository: run.head_repository, head_branch: 'main',
        event: 'workflow_dispatch', path: '.github/workflows/candidate.yml', run_attempt: 1,
        run_number: 7, status: 'completed', conclusion: 'success',
    };
    const artifact = (name, id) => ({
        name, id, workflow_run: { id: 123, head_sha: base }, expired: false, digest: 'sha256:' + 'a'.repeat(64),
    });
    const artifacts = [artifact('validation-123-1', 999), artifact('core-123', full ? 997 : 998)];
    if (full) artifacts.push(artifact('firmware-123', 998));
    const published = [];
    const refs = [];
    const tip = { sha: main };
    function get(path) {
        switch (path) {
        case '/actions/runs/123': return build;
        case '/actions/runs/123/artifacts?per_page=100': return { total_count: artifacts.length, artifacts };
        case '/git/ref/heads/main': return { object: tip };
        case '/pulls/' + pr.number: return merged;
        case '/releases?per_page=100&page=1': return [release, ...published];
        case '/releases/42': return release;
        case '/git/matching-refs/tags/' + report.tag: return refs;
        case '/git/ref/tags/' + report.tag: return { object: { sha: head } };
        default: return api(path);
        }
    }
    const input = { ...env, BUILD_ID: '123', GITHUB_SHA: main, GITHUB_RUN_ID: '456',
        ACCEPTED: 'false', PUBLISH: 'false' };
    input.PIN = JSON.stringify(select(input, get));
    let writes = 0;
    function patch(path, body) {
        writes++;
        assert.equal(path, '/releases/42');
        assert.equal(body.draft, false);
        assert.equal(body.make_latest, full ? 'true' : 'false');
        assert.equal(body.target_commitish, head);
        assert.equal(body.tag_name, report.tag);
        assert.ok(!body.name.includes('[Candidate') && !body.body.includes('待实机验收'));
        assert.ok(body.body.includes('/actions/runs/123') && body.body.includes('/actions/runs/456'));
        assert.ok(!Object.hasOwn(body, 'assets'));
        return Object.assign(release, body, { published_at: '2027-01-01' });
    }
    const verify = () => promote(input, get, patch);
    const newer = { draft: false, prerelease: false, published_at: '2026-12-31', tag_name: report.tag.replace('123', '124') };
    published.push(
        { ...newer, tag_name: report.tag.replace('123', 'hotfix') },
        { ...newer, tag_name: report.tag.replace('123', '0124') },
        { ...newer, tag_name: report.tag.replace('123', '9999999999999999') },
        { ...newer, draft: true }, { ...newer, prerelease: true }, { ...newer, published_at: null });
    verify();
    published.push(newer);
    assert.throws(verify, /newer release/);
    published.pop();
    input.PUBLISH = 'true';
    assert.throws(verify, /hardware acceptance/);
    input.ACCEPTED = 'true';
    for (const [obj, key, value] of [
        [input, 'BUILD_ID', '../123'], [input, 'GITHUB_RUN_ATTEMPT', '2'], [input, 'GITHUB_REF', 'refs/heads/test'],
        [build, 'path', '.github/workflows/build.yml'], [build, 'conclusion', 'failure'], [build, 'run_attempt', 2],
        [artifacts[0], 'expired', true], [artifacts[0], 'id', 1001], [artifacts[1].workflow_run, 'id', 456],
        [merged, 'merged', false], [merged, 'merge_commit_sha', head], [tip, 'sha', base], [run, 'run_attempt', 2],
        [release, 'target_commitish', base], [release.assets[0], 'id', 888], [release.assets[0], 'size', 0],
        [release.assets[0], 'digest', 'sha256:bad'], [release.assets[0], 'state', 'new'],
    ]) {
        const old = obj[key];
        obj[key] = value;
        assert.throws(verify, undefined, key);
        obj[key] = old;
    }
    for (const changes of [{ schema: 1 }, { artifact_id: '111' }, { candidate_tree: base }, { files: {} }]) {
        fs.writeFileSync(receipt, JSON.stringify({ ...report, ...changes }));
        assert.throws(verify);
    }
    fs.writeFileSync(receipt, JSON.stringify(report));
    const file = 'tmp/release/sing-box-linux-arm64-zxsec.gz';
    const bytes = fs.readFileSync(file);
    fs.appendFileSync(file, 'bad');
    assert.throws(verify);
    fs.writeFileSync(file, bytes);
    refs.push({ ref: 'refs/tags/' + report.tag });
    assert.throws(verify, /tag already exists/);
    refs.pop();
    git('checkout', '-q', '--detach', head);
    assert.throws(() => promote({ ...input, GITHUB_SHA: head },
        path => path === '/pulls/' + pr.number ? { ...merged, merge_commit_sha: head } : get(path), patch));
    git('checkout', '-q', '--detach', main);
    assert.equal(writes, 0);
    verify();
    assert.throws(verify, /already published/);
    assert.equal(writes, 1);
    console.log('PASS ' + report.mode + ' promotion, dry run, stale inputs, asset identity and duplicate prevention');
};
