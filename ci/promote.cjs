'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { repo, sha, number, digest, git, github, snapshot } = require('./candidate.cjs');

function select(env, api = github) {
    const id = env.BUILD_ID;
    assert.match(id, number);
    assert.equal(env.GITHUB_REPOSITORY, repo);
    assert.equal(env.GITHUB_REF, 'refs/heads/main');
    assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'start a new dispatch');
    assert.match(env.GITHUB_SHA, sha);
    assert.match(env.PUBLISH, /^(true|false)$/);
    assert.match(env.ACCEPTED, /^(true|false)$/);
    if (env.PUBLISH === 'true') assert.equal(env.ACCEPTED, 'true', 'hardware acceptance required');
    const path = '/actions/runs/' + id;
    const run = api(path);
    assert.equal(run.id, Number(id));
    assert.equal(run.head_repository.full_name, repo);
    assert.equal(run.head_branch, 'main');
    assert.match(run.head_sha, sha);
    assert.equal(run.path, '.github/workflows/candidate.yml');
    assert.equal(run.event, 'workflow_dispatch');
    assert.equal(run.run_attempt, 1);
    assert.equal(run.status, 'completed');
    assert.equal(run.conclusion, 'success');
    assert.match(String(run.run_number), number);

    const { total_count, artifacts } = api(path + '/artifacts?per_page=100');
    assert.equal(artifacts.length, total_count);
    const full = artifacts.some(a => a.name === 'firmware-' + id);
    const names = ['core-' + id, 'validation-' + id + '-1'];
    if (full) names.push('firmware-' + id);
    assert.deepEqual(artifacts.map(a => a.name).sort(), names.sort());
    const pinned = {};
    for (const a of artifacts) {
        assert.equal(a.expired, false);
        assert.equal(a.workflow_run.id, run.id);
        assert.equal(a.workflow_run.head_sha, run.head_sha);
        assert.match(String(a.id), number);
        assert.match(a.digest, /^sha256:[0-9a-f]{64}$/);
        pinned[a.name] = { id: a.id, digest: a.digest };
    }
    return {
        base: run.head_sha, number: run.run_number, mode: full ? 'full' : 'sing-box',
        receipt: pinned['validation-' + id + '-1'], package: pinned[(full ? 'firmware-' : 'core-') + id],
    };
}

function read(path) {
    assert.ok(fs.lstatSync(path).isFile(), 'expected regular file');
    return fs.readFileSync(path);
}

function verifyFiles(report, pin) {
    const dir = 'tmp/release/';
    const names = ['build-info.json', 'sing-box-linux-arm64-zxsec.gz'];
    if (pin.mode === 'full') names.push('sysupgrade.bin', 'initramfs.itb', 'config.buildinfo');
    assert.deepEqual(fs.readdirSync(dir).sort(), [...names, 'SHA256SUMS'].sort());
    const manifest = read(dir + 'SHA256SUMS');
    assert.equal(digest(manifest), report.manifest_sha256);
    const files = Object.fromEntries(names.map(name => [name, digest(read(dir + name))]));
    assert.deepEqual(files, report.files);
    assert.deepEqual(manifest.toString().trimEnd().split('\n').sort(),
        names.map(name => files[name] + '  ' + name).sort());
    const info = JSON.parse(read(dir + 'build-info.json'));
    assert.equal(info.commit, report.candidate_sha);
    assert.equal(info.mode, pin.mode);
    assert.deepEqual(info.versions, report.versions);
    for (const [section, fields] of Object.entries(report.pins)) {
        for (const [key, value] of Object.entries(fields)) assert.equal(info.versions[section][key], value);
    }
    return { ...files, SHA256SUMS: report.manifest_sha256 };
}

function verifyRelease(release, report, files, draft) {
    assert.equal(release.id, report.release_id);
    assert.equal(release.tag_name, report.tag);
    assert.equal(release.target_commitish, report.candidate_sha);
    assert.equal(release.draft, draft, 'unexpected draft status');
    assert.equal(release.prerelease, false);
    assert.deepEqual(release.assets.map(a => a.name).sort(), Object.keys(files).sort());
    for (const asset of release.assets) {
        assert.ok(Number.isSafeInteger(asset.id) && asset.id > 0);
        assert.equal(asset.id, report.asset_ids[asset.name], 'asset replaced');
        assert.equal(asset.state, 'uploaded');
        assert.equal(asset.digest, 'sha256:' + files[asset.name]);
        assert.equal(asset.size, fs.statSync('tmp/release/' + asset.name).size);
    }
}

function history(report, api) {
    const releases = [];
    const prefix = 'g7615av5-' + report.mode + '-';
    for (let page = 1; ; page++) {
        const batch = api('/releases?per_page=100&page=' + page);
        for (const { id, tag_name, draft, prerelease, published_at } of batch) {
            releases.push({ id, tag_name, draft, prerelease, published_at });
            if (draft !== false || prerelease !== false || !published_at || !tag_name.startsWith(prefix)) continue;
            const run = tag_name.slice(prefix.length);
            if (number.test(run)) {
                assert.ok(Number(run) < Number(report.build_run_id),
                    'same or newer release already published');
            }
        }
        if (batch.length < 100) break;
    }
    assert.deepEqual(releases.filter(r => r.tag_name === report.tag).map(r => r.id), [report.release_id]);
    return releases;
}

function publish(path, data) {
    return JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + path, '--method', 'PATCH', '--input', '-'],
        { input: JSON.stringify(data), encoding: 'utf8', timeout: 30000 }));
}

function promote(env, api = github, patch = publish) {
    const pin = select(env, api);
    assert.deepEqual(pin, JSON.parse(env.PIN), 'artifacts changed');
    assert.deepEqual(fs.readdirSync('tmp/receipt'), ['validation-report.json']);
    const report = JSON.parse(read('tmp/receipt/validation-report.json'));
    assert.equal(report.schema, 2);
    assert.equal(report.build_run_id, env.BUILD_ID);
    assert.equal(report.build_attempt, '1');
    assert.equal(report.artifact_id, String(pin.package.id));
    assert.equal(report.hardware_acceptance, 'pending');
    assert.equal(report.tag, 'g7615av5-' + pin.mode + '-' + env.BUILD_ID);
    assert.match(String(report.release_id), number);
    assert.match(String(report.pr), number);
    const main = env.GITHUB_SHA;
    assert.equal(git('rev-parse', 'HEAD').trim(), main);
    const pr = api('/pulls/' + report.pr);
    assert.equal(pr.merged, true);
    assert.equal(pr.merge_commit_sha, main, 'merge must still be the tip of main');
    // Preserve original commit identity as well as the exact tested source tree.
    assert.equal(git('show', '-s', '--format=%P', main).trim(), pin.base + ' ' + pr.head.sha);
    const expected = snapshot(pr, pin.base, pin.mode, api);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(report[key], value, key);
    assert.equal(git('rev-parse', main + '^{tree}').trim(), expected.candidate_tree);
    const files = verifyFiles(report, pin);
    const releases = history(report, api);
    const { title, notes } = JSON.parse(execFileSync(process.execPath,
        [require.resolve('./release-notes.cjs'), process.cwd()], {
            cwd: 'tmp/release', input: JSON.stringify(releases), encoding: 'utf8',
            env: { PATH: process.env.PATH, MODE: pin.mode, GITHUB_REPOSITORY: repo,
                GITHUB_RUN_ID: env.BUILD_ID, GITHUB_RUN_NUMBER: String(pin.number), GITHUB_SHA: pr.head.sha },
        }));
    const path = '/releases/' + report.release_id;
    const refs = api('/git/matching-refs/tags/' + report.tag);
    assert.ok(!refs.some(r => r.ref === 'refs/tags/' + report.tag), 'tag already exists');
    assert.equal(api('/git/ref/heads/main').object.sha, main, 'main advanced');
    verifyRelease(api(path), report, files, true);
    const summary = 'PR #' + report.pr + ' · ' + report.tag + ' · Release ' + report.release_id +
        '\n\n候选 ' + pr.head.sha + ' · 合并 ' + main + '\n\nSHA256SUMS ' + files.SHA256SUMS + '\n';
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
    if (env.PUBLISH === 'false') {
        fs.appendFileSync(env.GITHUB_STEP_SUMMARY, '\n仅核验通过，未发布。\n');
        return;
    }
    assert.match(env.GITHUB_RUN_ID, number);
    const url = 'https://github.com/' + repo;
    const body = notes + '\n\n已确认实机验收 · [PR #' + report.pr + '](' + url + '/pull/' + report.pr +
        ') · [合并提交](' + url + '/commit/' + main + ') · [发布记录](' + url + '/actions/runs/' + env.GITHUB_RUN_ID + ')';
    const result = patch(path, {
        name: title, body, tag_name: report.tag, target_commitish: pr.head.sha,
        draft: false, prerelease: false, make_latest: pin.mode === 'full' ? 'true' : 'false',
    });
    verifyRelease(result, report, files, false);
    verifyRelease(api(path), report, files, false);
    assert.equal(api('/git/ref/tags/' + report.tag).object.sha, pr.head.sha);
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, '\n已发布并复核原附件及标签。\n');
}

module.exports = { select, promote };
if (require.main === module) {
    const env = process.env;
    if (process.argv[2] === 'select') {
        const pin = select(env);
        fs.appendFileSync(env.GITHUB_OUTPUT, 'pin=' + JSON.stringify(pin) +
            '\nreceipt=' + pin.receipt.id + '\npackage=' + pin.package.id + '\n');
    } else if (process.argv[2] === 'verify') promote(env);
    else throw new Error('expected select or verify');
}
