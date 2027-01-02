'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { parseLock, newer, ahead } = require('./upstream.cjs');

const repo = 'trouvai11e/zwrt-sing-box-g7615av5-build';
const number = /^[1-9]\d{0,14}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const coreFile = 'sing-box-linux-arm64-zxsec.gz';
const packageModes = new Map([['core', 'sing-box'], ['firmware', 'full']]);
function github(path, body, method = 'PATCH') {
    const args = ['api', 'repos/' + repo + path];
    if (body) args.push('--method', method, '--input', '-');
    return JSON.parse(execFileSync('gh', args, { input: JSON.stringify(body), encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024 }));
}

function trusted(env) {
    assert.equal(env.GITHUB_REPOSITORY, repo);
    assert.equal(env.GITHUB_REF, 'refs/heads/main');
    assert.match(env.GITHUB_SHA, /^[0-9a-f]{40}$/);
    assert.match(env.GITHUB_RUN_ID, number);
    assert.match(env.GITHUB_RUN_ATTEMPT, number);
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), env.GITHUB_SHA);
}

function recordName(mode, source, event) {
    assert.ok(['full', 'sing-box'].includes(mode) && ['latest', 'pinned'].includes(source));
    const latest = mode === 'full' && source === 'latest';
    assert.ok(event === 'workflow_dispatch' || (latest && event === 'schedule'));
    return latest ? 'build-record' : 'manual-record';
}

function packageInfo(dir, mode, commit, lock) {
    const names = ['build-info.json', coreFile];
    if (mode === 'full') names.push('sysupgrade.bin', 'initramfs.itb', 'config.buildinfo');
    assert.deepEqual(fs.readdirSync(dir).sort(), [...names, 'SHA256SUMS'].sort());
    const files = {};
    for (const name of [...names, 'SHA256SUMS']) {
        const stat = fs.lstatSync(dir + name);
        assert.ok(stat.isFile() && stat.size > 0);
        files[name] = { size: stat.size, sha256: digest(fs.readFileSync(dir + name)) };
    }
    assert.equal(fs.readFileSync(dir + 'SHA256SUMS', 'utf8'),
        names.sort().map(name => files[name].sha256 + '  ' + name + '\n').join(''));
    const info = JSON.parse(fs.readFileSync(dir + 'build-info.json'));
    assert.equal(info.schema, 1);
    assert.equal(info.target, 'zte_g7615av5');
    assert.equal(info.commit, commit);
    assert.equal(info.mode, mode);
    const versions = parseLock(lock);
    assert.deepEqual(info.versions, versions, 'version lock mismatch');
    return { versions, files };
}

function findPackage(env) {
    trusted(env);
    assert.notEqual(env.GITHUB_RUN_ATTEMPT, '1');
    assert.ok(packageModes.has(env.PACKAGE_JOB));
    const name = env.PACKAGE_JOB + '-' + env.GITHUB_RUN_ID;
    const { total_count, artifacts } = github('/actions/runs/' + env.GITHUB_RUN_ID +
        '/artifacts?name=' + name + '&per_page=100');
    assert.equal(artifacts.length, total_count);
    assert.ok(artifacts.length <= 1, 'multiple artifacts named ' + name);
    const [artifact] = artifacts;
    if (!artifact) return;
    assert.equal(artifact.name, name);
    assert.equal(artifact.expired, false, 'artifact expired; start a new build run');
    assert.equal(artifact.workflow_run.id, Number(env.GITHUB_RUN_ID));
    assert.equal(artifact.workflow_run.head_sha, env.GITHUB_SHA);
    assert.match(String(artifact.id), number);
    assert.match(artifact.digest, /^sha256:[0-9a-f]{64}$/);
    fs.appendFileSync(env.GITHUB_OUTPUT, 'artifact=' + artifact.id + '\n');
}

function reusePackage(env) {
    trusted(env);
    assert.notEqual(env.GITHUB_RUN_ATTEMPT, '1');
    const mode = packageModes.get(env.PACKAGE_JOB);
    assert.ok(mode);
    assert.match(env.ARTIFACT_ID, number);
    const { files } = packageInfo('tmp/reused/', mode, env.GITHUB_SHA, fs.readFileSync('versions.toml', 'utf8'));
    if (mode === 'full') {
        assert.equal(digest(fs.readFileSync('tmp/input/' + coreFile)), files[coreFile].sha256, 'core artifact mismatch');
    }
    fs.appendFileSync(env.GITHUB_OUTPUT, 'artifact=' + env.ARTIFACT_ID + '\nchecksum=' + files.SHA256SUMS.sha256 + '\n');
}

function render(env, record, releases) {
    return JSON.parse(execFileSync(process.execPath, [require.resolve('./release-notes.cjs')], {
        cwd: 'tmp/release', input: JSON.stringify(releases), encoding: 'utf8',
        env: { PATH: process.env.PATH, MODE: record.mode, GITHUB_REPOSITORY: repo, GH_TOKEN: env.GH_TOKEN, PUBLISH: env.PUBLISH,
            GITHUB_RUN_ID: record.build_run_id, GITHUB_SHA: record.commit,
            ZWRT_SUMMARY: env.ZWRT_SUMMARY, SING_BOX_SUMMARY: env.SING_BOX_SUMMARY,
            RELEASE_SUMMARIES: record.release_id ? JSON.stringify(record.summaries) : env.RELEASE_SUMMARIES },
    }));
}

function upload(env, files) {
    const { MODE: mode, GITHUB_SHA: commit, GITHUB_RUN_ID: build_run_id } = env;
    const tag = 'g7615av5-' + mode + '-' + build_run_id;
    const record = { mode, commit, build_run_id, tag, files, asset_ids: {} };
    const releases = history(record, github);
    const { title, notes, summaries } = render(env, record, releases);
    const meta = { name: title, tag_name: tag, target_commitish: commit, draft: true };
    const prior = releases.filter(r => r.tag_name === tag);
    assert.ok(prior.length <= 1, 'duplicate tag');
    const { id } = prior[0] ?? github('/releases', { ...meta, body: '附件尚未上传并校验完毕，请勿发布。' }, 'POST');
    assert.match(String(id), number);
    record.release_id = id;
    const path = '/releases/' + id;
    for (const name of Object.keys(files)) {
        for (let attempt = 1; ; attempt++) {
            const state = github(path);
            verifyRelease(state, record, true, true);
            const asset = state.assets.find(a => a.name === name);
            if (asset?.state === 'uploaded') break;
            assert.ok(attempt <= 3, 'upload failed: ' + name);
            if (asset) execFileSync('gh', ['api', 'repos/' + repo + '/releases/assets/' + asset.id,
                '--method', 'DELETE', '--silent'], { timeout: 30000 });
            try {
                execFileSync('gh', ['api', '--method', 'POST', '-H', 'Content-Type: application/octet-stream',
                    '--input', name, 'https://uploads.github.com/repos/' + repo + path + '/assets?name=' + name,
                    '--silent'], { cwd: 'tmp/release', timeout: 600000, killSignal: 'SIGKILL' });
                break;
            } catch {
                execFileSync('sleep', [String(attempt)]);
            }
        }
    }
    const saved = github(path);
    record.asset_ids = Object.fromEntries(saved.assets.map(a => [a.name, a.id]));
    verifyRelease(saved, record, true);
    const result = github(path, { ...meta, body: notes });
    verifyRelease(result, record, true);
    return { id, tag_name: tag, html_url: result.html_url, asset_ids: record.asset_ids, summaries };
}

function draft(env, send = upload) {
    trusted(env);
    const { MODE: mode, SOURCE: source, GITHUB_SHA: commit, GITHUB_RUN_ID: id, LOCK: lock } = env;
    recordName(mode, source, env.GITHUB_EVENT_NAME);
    assert.match(env.ARTIFACT_ID, number);
    const info = packageInfo('tmp/release/', mode, commit, Buffer.from(lock, 'base64').toString('utf8'));
    assert.equal(info.files.SHA256SUMS.sha256, env.EXPECTED);
    const { id: release_id, tag_name: tag, html_url, asset_ids, summaries } = send(env, info.files);
    assert.equal(tag, 'g7615av5-' + mode + '-' + id);
    assert.match(String(release_id), number);
    const record = { schema: 1, mode, source, commit, lock, ...info, release_id, tag, asset_ids, summaries,
        build_run_id: id, build_attempt: env.GITHUB_RUN_ATTEMPT, artifact_id: env.ARTIFACT_ID };
    fs.writeFileSync('tmp/build-record.json', JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, '[待验收草稿](' + html_url + ') · Run ID ' + id + '\n');
}

function select(env, api = github) {
    trusted(env);
    assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
    assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'start a new dispatch');
    assert.match(env.PUBLISH, /^(true|false)$/);
    if (env.PUBLISH === 'true') assert.equal(env.ACCEPTED, 'true', 'hardware acceptance required');
    const id = env.BUILD_ID;
    assert.match(id, number);
    const path = '/actions/runs/' + id;
    const run = api(path);
    assert.equal(run.id, Number(id));
    assert.equal(run.head_repository.full_name, repo);
    assert.equal(run.head_branch, 'main');
    assert.equal(run.head_sha, env.GITHUB_SHA, 'main advanced');
    assert.equal(run.path, '.github/workflows/build.yml');
    assert.ok(['schedule', 'workflow_dispatch'].includes(run.event));
    assert.equal(run.status, 'completed');
    assert.equal(run.conclusion, 'success');
    assert.match(String(run.run_attempt), number);
    const { total_count, artifacts } = api(path + '/artifacts?per_page=100');
    assert.equal(artifacts.length, total_count);
    const full = artifacts.some(a => a.name === 'firmware-' + id);
    const receipt = artifacts.some(a => a.name === 'build-record') ? 'build-record' : 'manual-record';
    const names = ['core-' + id, receipt];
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
    return { event: run.event, attempt: String(run.run_attempt),
        mode: full ? 'full' : 'sing-box', receipt, record: pinned[receipt], package: pinned[(full ? 'firmware-' : 'core-') + id] };
}

function verifyRelease(release, record, draft, partial = false) {
    assert.equal(release.id, record.release_id);
    assert.equal(release.tag_name, record.tag);
    assert.equal(release.target_commitish, record.commit);
    assert.equal(release.draft, draft, 'unexpected draft status');
    assert.equal(release.prerelease, false);
    const names = release.assets.map(a => a.name);
    assert.equal(new Set(names).size, names.length, 'duplicate asset');
    if (!partial) assert.deepEqual(names.sort(), Object.keys(record.files).sort());
    for (const asset of release.assets) {
        assert.match(String(asset.id), number);
        assert.ok(Object.hasOwn(record.files, asset.name));
        if (partial && asset.state === 'starter') continue;
        if (!partial) assert.equal(asset.id, record.asset_ids[asset.name], 'asset replaced');
        assert.equal(asset.state, 'uploaded');
        assert.equal(asset.digest, 'sha256:' + record.files[asset.name].sha256);
        assert.equal(asset.size, record.files[asset.name].size);
    }
}

function history(record, api) {
    const releases = [];
    const prefix = 'g7615av5-' + record.mode + '-';
    for (let page = 1; ; page++) {
        const batch = api('/releases?per_page=100&page=' + page);
        for (const { id, tag_name, draft, prerelease, published_at, assets } of batch) {
            releases.push({ id, tag_name, draft, prerelease, published_at,
                has_build_info: assets?.some(a => a.name === 'build-info.json') });
            if (!record.release_id || draft !== false || prerelease !== false || !published_at || !tag_name.startsWith(prefix)) continue;
            const run = tag_name.slice(prefix.length);
            if (number.test(run)) assert.ok(Number(run) < Number(record.build_run_id), 'same or newer release already published');
        }
        if (batch.length < 100) break;
    }
    if (record.release_id) assert.deepEqual(releases.filter(r => r.tag_name === record.tag).map(r => r.id), [record.release_id]);
    return releases;
}

function publish(env, api = github) {
    const pin = select(env, api);
    assert.deepEqual(pin, JSON.parse(env.PIN), 'artifacts changed');
    assert.deepEqual(fs.readdirSync('tmp/receipt'), ['build-record.json']);
    const record = JSON.parse(fs.readFileSync('tmp/receipt/build-record.json'));
    assert.equal(record.schema, 1);
    assert.equal(record.build_run_id, env.BUILD_ID);
    assert.equal(record.build_attempt, pin.attempt);
    assert.equal(record.artifact_id, String(pin.package.id));
    assert.equal(record.commit, env.GITHUB_SHA);
    assert.equal(record.mode, pin.mode);
    assert.equal(recordName(pin.mode, record.source, pin.event), pin.receipt);
    assert.equal(record.tag, 'g7615av5-' + pin.mode + '-' + env.BUILD_ID);
    assert.match(String(record.release_id), number);
    const sum = record.files.SHA256SUMS.sha256;
    const info = packageInfo('tmp/release/', pin.mode, record.commit, Buffer.from(record.lock, 'base64').toString('utf8'));
    assert.deepEqual(info, { versions: record.versions, files: record.files });
    const releases = history(record, api);
    const { title, notes, previousVersions } = render(env, record, releases);
    if (previousVersions) {
        const { sing_box, zwrt } = record.versions, old = previousVersions.sing_box;
        if (sing_box.version === old.version) assert.equal(sing_box.commit, old.commit, 'release tag moved');
        else assert.ok(newer(sing_box.version, old.version), 'sing-box downgrade');
        if (pin.mode === 'full') ahead(previousVersions.zwrt.commit, zwrt.commit);
    }
    const path = '/releases/' + record.release_id;
    const refs = api('/git/matching-refs/tags/' + record.tag);
    assert.ok(!refs.some(r => r.ref === 'refs/tags/' + record.tag), 'tag already exists');
    assert.equal(api('/git/ref/heads/main').object.sha, record.commit, 'main advanced');
    verifyRelease(api(path), record, true);
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, record.tag + ' · Release ' + record.release_id + '\n\nSHA256SUMS ' + sum + '\n');
    if (env.PUBLISH === 'false') {
        fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `\n仅核验通过，未发布。\n\n# ${title}\n\n${notes}\n`);
        return;
    }
    const result = api(path, { name: title, body: notes, tag_name: record.tag, target_commitish: record.commit,
        draft: false, prerelease: false, make_latest: String(pin.mode === 'full') });
    verifyRelease(result, record, false);
    verifyRelease(api(path), record, false);
    assert.equal(api('/git/ref/tags/' + record.tag).object.sha, record.commit);
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, '\n已发布并复核原附件及标签。\n');
}

module.exports = { draft, select, publish };
if (require.main === module) {
    const env = process.env;
    switch (process.argv[2]) {
    case 'find-package': findPackage(env); break;
    case 'reuse-package': reusePackage(env); break;
    case 'summarize': {
        trusted(env);
        const repository = github('');
        assert.ok(repository.visibility === 'public' && repository.owner.type === 'User' &&
            repository.owner.id === 129175235 && repository.id === 1519429700);
        const { MODE: mode, GITHUB_RUN_ID: build_run_id } = env;
        recordName(mode, env.SOURCE, env.GITHUB_EVENT_NAME);
        const { summarize } = require('./copilot-summary.cjs');
        const versions = parseLock(fs.readFileSync('versions.toml', 'utf8'));
        const releases = history({ mode, build_run_id }, github);
        const result = summarize(mode, build_run_id, versions, releases);
        fs.appendFileSync(env.GITHUB_OUTPUT, 'summaries=' + JSON.stringify(result) + '\n');
        break;
    }
    case 'draft': draft(env); break;
    case 'select': {
        const pin = select(env);
        fs.appendFileSync(env.GITHUB_OUTPUT, 'pin=' + JSON.stringify(pin) +
            '\nrecord=' + pin.record.id + '\npackage=' + pin.package.id + '\n');
        break;
    }
    case 'publish': publish(env); break;
    default: throw new Error('expected find-package, reuse-package, summarize, draft, select or publish');
    }
}
