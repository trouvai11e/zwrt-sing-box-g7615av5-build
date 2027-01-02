'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { draft, select, publish } = require('../ci/release.cjs');
const { parseLock } = require('../ci/upstream.cjs');

const repo = 'trouvai11e/zwrt-sing-box-g7615av5-build';
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const lock = fs.readFileSync('versions.toml');
const digest = data => createHash('sha256').update(data).digest('hex');
const beijingDate = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10).replaceAll('-', '.');

for (const [job, mode, sample] of [['core', 'sing-box', '13-core'], ['firmware', 'full', '14-full']]) {
    test(job + ' reruns keep the original artifact for the same run', t => {
        const root = process.cwd();
        const script = require.resolve('../ci/release.cjs');
        fs.mkdirSync('tmp', { recursive: true });
        const work = fs.mkdtempSync(root + '/tmp/reuse-');
        t.after(() => { process.chdir(root); fs.rmSync(work, { recursive: true }); });
        process.chdir(work);

        const id = 998;
        const name = job + '-123';
        const artifact = { id, name, digest: 'sha256:' + 'a'.repeat(64), expired: false,
            workflow_run: { id: 123, head_sha: sha } };
        const env = { PATH: work + ':' + process.env.PATH, GITHUB_REPOSITORY: repo,
            GITHUB_SHA: sha, GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2',
            PACKAGE_JOB: job, GITHUB_OUTPUT: 'output', ARTIFACT_ID: String(id) };
        fs.writeFileSync('gh', '#!/bin/sh\nset -eu\n' +
            'test "$#" = 2 && test "$1" = api && ' +
            'test "$2" = "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts?name=$PACKAGE_JOB-$GITHUB_RUN_ID&per_page=100" || exit 1\n' +
            'cat response.json\n', { mode: 0o755 });
        function response(artifacts) {
            fs.writeFileSync('response.json', JSON.stringify({ total_count: artifacts.length, artifacts }));
        }
        function run(command, attempt = '2') {
            fs.writeFileSync('output', '');
            execFileSync(process.execPath, [script, command], { env: { ...env, GITHUB_RUN_ATTEMPT: attempt } });
            return fs.readFileSync('output', 'utf8');
        }

        response([]);
        assert.equal(run('find-package'), '');
        response([artifact]);
        assert.equal(run('find-package'), 'artifact=998\n');
        for (const bad of [[artifact, { ...artifact, id: 999 }], [{ ...artifact, expired: true }],
            [{ ...artifact, workflow_run: { id: 456, head_sha: sha } }]]) {
            response(bad);
            assert.throws(() => run('find-package'));
            assert.equal(fs.readFileSync('output', 'utf8'), '');
        }

        const dir = 'tmp/reused';
        fs.mkdirSync('tmp');
        fs.cpSync(root + '/spec/cases/' + sample + '.in/out', dir, { recursive: true });
        const meta = dir + '/build-info.json';
        const info = JSON.parse(fs.readFileSync(meta, 'utf8'));
        const versions = parseLock(lock.toString());
        fs.writeFileSync(meta, JSON.stringify({ ...info, commit: sha, versions }));
        const manifest = fs.readdirSync(dir).sort().filter(file => file !== 'SHA256SUMS')
            .map(file => digest(fs.readFileSync(dir + '/' + file)) + '  ' + file + '\n').join('');
        fs.writeFileSync(dir + '/SHA256SUMS', manifest);
        fs.writeFileSync('versions.toml', lock);
        const core = '/sing-box-linux-arm64-zxsec.gz';
        if (mode === 'full') {
            fs.mkdirSync('tmp/input');
            fs.copyFileSync(dir + core, 'tmp/input' + core);
        }
        response([artifact]);
        const outputs = 'artifact=998\nchecksum=' + digest(manifest) + '\n';
        for (const attempt of ['2', '3']) {
            assert.equal(run('find-package', attempt), 'artifact=998\n');
            assert.equal(run('reuse-package', attempt), outputs);
            assert.equal(fs.readFileSync(dir + '/SHA256SUMS', 'utf8'), manifest);
        }
        const version = versions.sing_box.version;
        const changed = lock.toString().replace(version, version + '0');
        assert.equal(parseLock(changed).sing_box.version, version + '0');
        fs.writeFileSync('versions.toml', changed);
        assert.throws(() => run('reuse-package'));
        assert.equal(fs.readFileSync('output', 'utf8'), '');
        fs.writeFileSync('versions.toml', lock);
        fs.appendFileSync(mode === 'full' ? 'tmp/input' + core : dir + core, 'unexpected bytes');
        assert.throws(() => run('reuse-package'));
        assert.equal(fs.readFileSync('output', 'utf8'), '');
    });
}

for (const mode of ['full', 'sing-box']) test(mode + ' goes from a verified package to the original release', t => {
    const root = process.cwd();
    fs.mkdirSync('tmp', { recursive: true });
    const work = fs.mkdtempSync(root + '/tmp/release-');
    t.after(() => { process.chdir(root); fs.rmSync(work, { recursive: true }); });
    process.chdir(work);
    const path = process.env.PATH;
    t.after(() => { process.env.PATH = path; });
    process.env.PATH = work + ':' + path;
    fs.writeFileSync('gh', '#!/bin/sh\ncase "$1" in release) cat ../../prior.json ;; api) echo behind ;; *) exit 1 ;; esac\n', { mode: 0o755 });
    fs.mkdirSync('tmp/release', { recursive: true });
    fs.mkdirSync('tmp/receipt');
    const full = mode === 'full';
    const source = full ? 'latest' : 'pinned';
    const versions = parseLock(lock.toString());
    const info = {
        schema: 1, commit: sha, mode, versions, target: 'zte_g7615av5',
        sing_box_version: versions.sing_box.version + '-zxsec-' + sha.slice(0, 12),
        zwrt_revision: 'r42-' + versions.zwrt.commit.slice(0, 10), zwrt_release: '25.12',
    };
    const files = { 'build-info.json': JSON.stringify(info), 'sing-box-linux-arm64-zxsec.gz': 'core' };
    if (full) Object.assign(files, { 'sysupgrade.bin': 'sys', 'initramfs.itb': 'recovery', 'config.buildinfo': 'config' });
    files.SHA256SUMS = Object.keys(files).sort().map(name => digest(files[name]) + '  ' + name + '\n').join('');
    const assets = Object.entries(files).map(([name, data], i) => {
        fs.writeFileSync('tmp/release/' + name, data);
        return { id: 100 + i, name, size: Buffer.byteLength(data), digest: 'sha256:' + digest(data), state: 'uploaded' };
    });
    const tag = 'g7615av5-' + mode + '-123';
    const release = { id: 42, tag_name: tag, target_commitish: sha, assets, draft: true, prerelease: false };
    const summaries = {
        sing_box: { from: null, to: versions.sing_box.commit, details: '- 修复 UDP 转发' },
    };
    if (full) summaries.zwrt = { from: null, to: versions.zwrt.commit, details: '- 修复无线唤醒' };
    const env = {
        GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_REF: 'refs/heads/main', GITHUB_STEP_SUMMARY: 'summary',
        GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', GITHUB_EVENT_NAME: full ? 'schedule' : 'workflow_dispatch',
        SOURCE: source, MODE: mode, EXPECTED: digest(files.SHA256SUMS), LOCK: lock.toString('base64'), ARTIFACT_ID: '998',
        RELEASE_SUMMARIES: JSON.stringify(summaries),
    };
    let uploads = 0;
    function upload() {
        uploads++;
        return { id: 42, tag_name: tag, summaries, asset_ids: Object.fromEntries(assets.map(a => [a.name, a.id])) };
    }
    for (const [key, field] of [['go', 'sha256'], ['zig', 'sha256'], ['dashboard', 'commit'],
        ['sing_box', 'commit'], ['zwrt', 'commit']]) {
        const value = versions[key][field];
        const changed = (value[0] === '0' ? '1' : '0') + value.slice(1);
        const [before, after] = lock.toString().split('[' + key + ']');
        const bad = before + '[' + key + ']' + after.replace(value, changed);
        assert.throws(() => draft({ ...env, LOCK: Buffer.from(bad).toString('base64') }, upload), assert.AssertionError);
    }
    assert.throws(() => draft({ ...env, EXPECTED: '0'.repeat(64) }, upload));
    draft(env, upload);
    assert.equal(uploads, 1);
    const receipt = 'tmp/receipt/build-record.json';
    fs.copyFileSync('tmp/build-record.json', receipt);
    const record = JSON.parse(fs.readFileSync(receipt));
    assert.deepEqual(record.versions, versions);
    assert.deepEqual(record.summaries, summaries);
    assert.equal(record.source, source);
    assert.equal(record.commit, sha);
    const run = {
        id: 123, head_sha: sha, head_repository: { full_name: repo }, head_branch: 'main', event: env.GITHUB_EVENT_NAME,
        path: '.github/workflows/build.yml', run_attempt: 2, run_number: 7, status: 'completed', conclusion: 'success',
    };
    const artifact = (name, id) => ({
        name, id, workflow_run: { id: 123, head_sha: sha }, expired: false, digest: 'sha256:' + 'a'.repeat(64),
    });
    const artifacts = [artifact(full ? 'build-record' : 'manual-record', 999), artifact('core-123', full ? 997 : 998)];
    if (full) artifacts.push(artifact('firmware-123', 998));
    const releases = [release], refs = [], tip = { sha };
    let writes = 0;
    function api(path, body) {
        switch (path) {
        case '/actions/runs/123': return run;
        case '/actions/runs/123/artifacts?per_page=100': return { total_count: artifacts.length, artifacts };
        case '/git/ref/heads/main': return { object: tip };
        case '/releases?per_page=100&page=1': return releases;
        case '/git/matching-refs/tags/' + tag: return refs;
        case '/git/ref/tags/' + tag: return { object: { sha } };
        case '/releases/42':
            if (!body) return release;
            writes++;
            assert.equal(body.draft, false);
            assert.equal(body.make_latest, String(full));
            const title = (full ? 'ZWRT G7615AV5 · r42 · ' : '') +
                'sing-box v' + versions.sing_box.version + ' ZXSEC · ' + (full ? '' : 'Linux ARM64 · ');
            assert.ok([publishDay, beijingDate()].some(date => body.name === title + date), body.name);
            assert.deepEqual(body.body.match(/^## .+$/gm), full ? ['## ZWRT', '## sing-box'] : ['## sing-box']);
            assert.ok(body.body.includes('https://github.com/SagerNet/sing-box/releases/tag/v' + versions.sing_box.version));
            assert.equal(body.body.includes('https://github.com/fxfall/ZWRT/commit/' + versions.zwrt.commit), full);
            assert.equal(body.body.includes('修复无线唤醒'), full);
            assert.ok(body.body.includes('修复 UDP 转发'));
            assert.doesNotMatch(body.body, /actions\/runs|实机验收|sysupgrade\.bin|SHA256SUMS|Build \d/);
            assert.ok(preview.includes(body.body));
            assert.ok(!Object.hasOwn(body, 'assets'));
            return Object.assign(release, body, { published_at: '2027-01-01' });
        default: throw new Error('unexpected path ' + path);
        }
    }
    const input = { ...env, BUILD_ID: '123', GITHUB_RUN_ID: '456', GITHUB_RUN_ATTEMPT: '1',
        RELEASE_SUMMARIES: undefined, ZWRT_SUMMARY: '', SING_BOX_SUMMARY: '',
        GITHUB_EVENT_NAME: 'workflow_dispatch', ACCEPTED: 'false', PUBLISH: 'false' };
    input.GH_TOKEN = 'fixture';
    input.PIN = JSON.stringify(select(input, api));
    const verify = () => publish(input, api);
    fs.writeFileSync('summary', '');
    publish({ ...input, SING_BOX_SUMMARY: '手填代理说明' }, api);
    const edited = fs.readFileSync('summary', 'utf8');
    assert.ok(edited.includes('手填代理说明'));
    assert.equal(edited.includes('修复无线唤醒'), full);
    assert.ok(!edited.includes('修复 UDP 转发'));
    fs.writeFileSync('summary', '');
    verify();
    assert.equal(writes, 0);
    const preview = fs.readFileSync('summary', 'utf8');
    assert.ok(preview.includes('修复 UDP 转发'));
    assert.equal(preview.includes('修复无线唤醒'), full);
    assert.ok(!preview.includes('手填代理说明'));
    releases.push({ draft: false, prerelease: false, published_at: '2027-01-01', tag_name: tag.replace('123', '124') });
    assert.throws(verify, assert.AssertionError, 'a newer release exists');
    releases.pop();
    releases.push({ draft: false, prerelease: false, published_at: '2026-12-30', assets, tag_name: tag.replace('123', '122') });
    function previous(component, changes) {
        const prior = structuredClone(info);
        Object.assign(prior.versions[component], changes);
        fs.writeFileSync('prior.json', JSON.stringify(prior));
    }
    previous('sing_box', { version: '9999.0.0' });
    assert.throws(verify, assert.AssertionError, 'sing-box downgrade');
    previous('sing_box', { commit: 'a'.repeat(40) });
    assert.throws(verify, assert.AssertionError, 'same version with different commit');
    if (full) {
        previous('zwrt', { commit: 'a'.repeat(40) });
        assert.throws(verify, assert.AssertionError, 'ZWRT history moved backwards');
    }
    previous('sing_box', {});
    verify();
    releases.pop();
    input.PUBLISH = 'true';
    assert.throws(verify, assert.AssertionError, 'missing hardware acceptance');
    input.ACCEPTED = 'true';
    for (const [obj, key, value] of [
        [input, 'BUILD_ID', '../123'], [input, 'GITHUB_RUN_ATTEMPT', '2'], [input, 'GITHUB_REF', 'refs/heads/test'],
        [run, 'path', '.github/workflows/validation.yml'], [run, 'conclusion', 'failure'], [run, 'run_attempt', 1],
        [run, 'event', 'pull_request'], [run, 'head_sha', 'a'.repeat(40)], [tip, 'sha', 'b'.repeat(40)],
        [artifacts[0], 'expired', true], [artifacts[0], 'id', 1001], [artifacts[1].workflow_run, 'id', 456],
        [release, 'target_commitish', 'other'], [assets[0], 'id', 888], [assets[0], 'size', 0],
        [assets[0], 'digest', 'sha256:bad'], [assets[0], 'state', 'new'],
    ]) {
        const old = obj[key];
        obj[key] = value;
        assert.throws(verify, undefined, key);
        obj[key] = old;
    }
    for (const changes of [{ artifact_id: '111' }, { source: 'other' }, { lock: '' }, { versions: {} }, { files: {} }]) {
        fs.writeFileSync(receipt, JSON.stringify({ ...record, ...changes }));
        assert.throws(verify);
    }
    fs.writeFileSync(receipt, JSON.stringify(record));
    const file = 'tmp/release/sing-box-linux-arm64-zxsec.gz';
    fs.appendFileSync(file, 'bad');
    assert.throws(verify);
    fs.writeFileSync(file, 'core');
    refs.push({ ref: 'refs/tags/' + tag });
    assert.throws(verify, assert.AssertionError, 'existing tag');
    refs.pop();
    assert.equal(writes, 0);
    const publishDay = beijingDate();
    verify();
    assert.throws(verify, assert.AssertionError, 'repeat publication');
    assert.equal(writes, 1);
});
