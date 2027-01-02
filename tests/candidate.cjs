'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { resolve, draft } = require('../ci/candidate.cjs');

const work = process.argv[2];
const root = process.cwd();
const repo = 'trouvai11e/zwrt-sing-box-g7615av5-build';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
assert.equal(execFileSync('bash', ['-c', 'command -v gh'], { encoding: 'utf8' }).trim(), work + '/gh');
process.chdir(work + '/source');
fs.symlinkSync(root + '/ci', 'ci');
fs.mkdirSync('patches');
const patch = Buffer.alloc(1024 * 1024 + 1, 0xff);
fs.writeFileSync('patches/fixture.patch', patch);
git('add', 'patches');
const lock = fs.readFileSync(root + '/versions.toml', 'utf8');
function commit(content) {
    fs.writeFileSync('versions.toml', content);
    git('add', 'versions.toml');
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'test: candidate');
    return git('rev-parse', 'HEAD');
}
const base = commit(lock);
const update = lock.replace(/(\[zwrt\][\s\S]*?commit = ")[a-f0-9]+/, '$1' + 'a'.repeat(40));
const head = commit(update);
const unexpected = commit(update.replace('github.com', 'example.invalid'));
const both = commit(update.replace(/version = "[^"]+"/, 'version = "9.1.2"'));
git('checkout', '-q', '--detach', base);
const core = commit(lock.replace(/version = "[^"]+"/, 'version = "9.1.2"')
    .replace(/commit = "[a-f0-9]+"/, 'commit = "' + 'b'.repeat(40) + '"'));
git('checkout', '-q', '--detach', base);
const env = {
    ...process.env, GITHUB_SHA: base, GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ATTEMPT: '1',
    PR: '7', MODE: 'full', ARTIFACT_ID: '998', GITHUB_STEP_SUMMARY: work + '/summary',
    FAKE_DB: work + '/candidate.json',
};
function fixture(number, ref, sha, id) {
    const pr = {
        number, state: 'open', merged: false,
        base: { ref: 'main', sha: base, repo: { full_name: repo } },
        head: { ref, sha, repo: { full_name: repo } },
    };
    const run = {
        id, run_attempt: 1, conclusion: 'success', head_repository: { full_name: repo },
        head_sha: sha, head_branch: ref,
    };
    const job = { name: 'Project Validation', head_sha: sha, conclusion: 'success' };
    function api(path) {
        if (path === '/git/ref/heads/main') return { object: { sha: base } };
        if (path === '/pulls/' + number) return pr;
        if (path.startsWith('/actions/workflows/validation.yml/runs?')) {
            const query = new URLSearchParams(path.split('?')[1]);
            assert.equal(query.get('event'), 'pull_request');
            assert.equal(query.get('head_sha'), sha);
            assert.equal(query.get('branch'), ref);
            assert.equal(query.get('status'), 'completed');
            return { workflow_runs: [run] };
        }
        assert.equal(path, '/actions/runs/' + id + '/attempts/' + run.run_attempt + '/jobs');
        return { jobs: [job] };
    }
    return { api, pr, run, job };
}
const { api, pr, run, job } = fixture(7, 'upgrade/zwrt-test', head, 91);
const snapshot = resolve(env, api);
assert.equal(snapshot.candidate_tree, git('rev-parse', head + '^{tree}'));
assert.equal(snapshot.pins.zwrt.commit, 'a'.repeat(40));
for (const section of ['dashboard', 'go', 'zig']) {
    const fields = update.split('[' + section + ']\n')[1].split('\n\n')[0].trim().split('\n');
    for (const line of fields) {
        const [key, value] = line.split(' = ');
        assert.equal(snapshot.pins[section]?.[key], JSON.parse(value), section + '.' + key);
    }
}
assert.equal(snapshot.patch_sha256['patches/fixture.patch'], createHash('sha256').update(patch).digest('hex'));
for (const changes of [{ MODE: 'sing-box' }, { PR: '7/../8' }, { GITHUB_RUN_ATTEMPT: '2' }]) {
    assert.throws(() => resolve({ ...env, ...changes }, api));
}
for (const [obj, key, value] of [
    [pr, 'state', 'closed'], [pr, 'merged', true], [pr.head.repo, 'full_name', 'fork/project'],
    [pr.head, 'ref', 'feature/test'], [pr.base, 'sha', head], [pr.head, 'sha', unexpected],
    [pr.head, 'sha', both], [run, 'head_sha', base], [run, 'conclusion', 'failure'], [run, 'run_attempt', 0],
]) {
    const old = obj[key];
    obj[key] = value;
    assert.throws(() => resolve(env, api));
    obj[key] = old;
}
const sb = fixture(8, 'upgrade/sing-box-test', core, 92);
const coreEnv = { ...env, MODE: 'sing-box', PR: '8', FAKE_DB: work + '/core-candidate.json' };
assert.throws(() => resolve(coreEnv, path => path.endsWith('/jobs') ? { jobs: [job] } : sb.api(path)),
    /missing successful Project Validation/);
assert.equal(resolve(coreEnv, sb.api).pins.sing_box.version, '9.1.2');

// The prior draft test created a synthetic full package. Bind its metadata to this fixture.
fs.cpSync(work + '/full', 'tmp/release', { recursive: true });
const info = JSON.parse(fs.readFileSync('tmp/release/build-info.json'));
info.versions = snapshot.pins;
info.commit = head;
info.sing_box_version = info.versions.sing_box.version + '-zxsec-' + head.slice(0, 12);
info.zwrt_revision = 'r42-' + 'a'.repeat(10);
const sum = bytes => createHash('sha256').update(bytes).digest('hex');
function packageMetadata(metadata) {
    fs.writeFileSync('tmp/release/build-info.json', JSON.stringify(metadata));
    const manifest = fs.readdirSync('tmp/release').filter(f => f !== 'SHA256SUMS')
        .map(f => sum(fs.readFileSync('tmp/release/' + f)) + '  ' + f + '\n').join('');
    fs.writeFileSync('tmp/release/SHA256SUMS', manifest);
    return sum(manifest);
}
Object.assign(env, { SNAPSHOT: JSON.stringify(snapshot), CANDIDATE_SHA: head });
for (const [name, key] of [['dashboard', 'commit'], ['go', 'sha256'], ['zig', 'version']]) {
    const bad = structuredClone(info);
    bad.versions[name][key] = 'stale';
    assert.throws(() => draft({ ...env, EXPECTED: packageMetadata(bad) }, api), /version lock mismatch/);
}
env.EXPECTED = packageMetadata(info);
assert.throws(() => draft({ ...env, EXPECTED: '0'.repeat(64) }, api));
run.run_attempt++;
assert.throws(() => draft(env, api), /candidate or validation changed/);
assert.ok(!fs.existsSync(env.FAKE_DB));
run.run_attempt--;
fs.writeFileSync(env.FAKE_DB, '');
draft(env, api);
const report = JSON.parse(fs.readFileSync('tmp/validation-report.json'));
const release = JSON.parse(fs.readFileSync(env.FAKE_DB));
assert.equal(release.draft, true);
assert.equal(release.target_commitish, head);
assert.ok(release.name.startsWith('[Candidate #7]'));
assert.equal(report.release_id, release.id);
assert.equal(report.artifact_id, '998');
assert.equal(report.build_run_id, '123');
assert.equal(report.manifest_sha256, env.EXPECTED);
assert.equal(report.hardware_acceptance, 'pending');
assert.equal(release.assets.length, 6);
for (const file of release.assets) {
    if (file.name !== 'SHA256SUMS') assert.equal(file.digest, 'sha256:' + report.files[file.name]);
}
console.log('PASS candidate selection, stale validation, pinned draft and separate receipt');
const exercise = require('./promotion.cjs');
exercise({ git, env, api, run, pr, report, release });

git('checkout', '-q', '--detach', base);
fs.renameSync('tmp', 'full-test');
fs.writeFileSync(coreEnv.FAKE_DB, '');
fs.cpSync(work + '/sing-box', 'tmp/release', { recursive: true });
const pins = resolve(coreEnv, sb.api);
const metadata = JSON.parse(fs.readFileSync('tmp/release/build-info.json'));
Object.assign(metadata.versions, pins.pins);
metadata.commit = core;
metadata.sing_box_version = '9.1.2-zxsec-' + core.slice(0, 12);
draft({ ...coreEnv, SNAPSHOT: JSON.stringify(pins), CANDIDATE_SHA: core, EXPECTED: packageMetadata(metadata) }, sb.api);
exercise({ git, env: coreEnv, ...sb, report: JSON.parse(fs.readFileSync('tmp/validation-report.json')),
    release: JSON.parse(fs.readFileSync(coreEnv.FAKE_DB)) });
