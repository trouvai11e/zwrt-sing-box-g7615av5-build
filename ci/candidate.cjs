'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { stable } = require('./upstream.cjs');

const repo = 'trouvai11e/zwrt-sing-box-g7615av5-build';
const sha = /^[0-9a-f]{40}$/;
const number = /^[1-9]\d{0,14}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const patchDigest = ref => digest(execFileSync('git', ['cat-file', 'blob', ref], { maxBuffer: 100 * 1024 * 1024 }));
const github = path => JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + path], {
    encoding: 'utf8', timeout: 30000,
}));

// Permit only literal substitutions in the existing lock. Never execute PR code here.
function upgrade(before, after, mode) {
    const old = before.split('\n');
    const lines = after.split('\n');
    assert.equal(lines.length, old.length, 'unexpected lock structure');
    let section;
    const changed = [];
    const pins = {};
    for (const [i, line] of old.entries()) {
        if (line.startsWith('[')) section = line.slice(1, -1);
        const field = /^(version|commit) = "([^"]+)"$/.exec(line);
        if (field && ['sing_box', 'zwrt'].includes(section)) {
            const [, key] = field;
            const next = /^(version|commit) = "([^"]+)"$/.exec(lines[i]);
            assert.equal(next?.[1], key, 'invalid lock entry');
            if (key === 'version') stable(next[2]);
            else assert.match(next[2], sha);
            (pins[section] ??= {})[key] = next[2];
            if (lines[i] !== line) changed.push(section + '.' + key);
        } else assert.equal(lines[i], line, 'unexpected lock change');
    }
    if (changed.includes('zwrt.commit')) {
        assert.deepEqual(changed, ['zwrt.commit']);
        assert.equal(mode, 'full', 'ZWRT requires a full build');
        return { component: 'zwrt', pins };
    }
    assert.deepEqual(changed.sort(), ['sing_box.commit', 'sing_box.version']);
    return { component: 'sing-box', pins };
}

function resolve(env, api = github) {
    const { PR, MODE, GITHUB_SHA: base } = env;
    assert.equal(env.GITHUB_REPOSITORY, repo);
    assert.equal(env.GITHUB_REF, 'refs/heads/main');
    assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'start a new candidate run');
    assert.match(PR, number);
    assert.match(base, sha);
    assert.ok(['full', 'sing-box'].includes(MODE));
    assert.equal(git('rev-parse', 'HEAD').trim(), base);
    assert.equal(api('/git/ref/heads/main').object.sha, base, 'main advanced');
    const pr = api('/pulls/' + PR);
    assert.equal(pr.number, Number(PR));
    assert.equal(pr.state, 'open');
    assert.equal(pr.merged, false);
    assert.equal(pr.base.sha, base, 'main advanced');
    return snapshot(pr, base, MODE, api);
}

function snapshot(pr, base, MODE, api) {
    assert.equal(pr.base.repo.full_name, repo);
    assert.equal(pr.head.repo.full_name, repo);
    assert.equal(pr.base.ref, 'main');
    const head = pr.head.sha;
    assert.match(head, sha);
    git('merge-base', '--is-ancestor', base, head);
    assert.equal(git('diff', '--no-renames', '--name-only', '-z', base, head), 'versions.toml\0');
    assert.match(git('ls-tree', head, 'versions.toml'), /^100644 blob /);
    const lock = git('show', head + ':versions.toml');
    const { component, pins } = upgrade(git('show', base + ':versions.toml'), lock, MODE);
    assert.ok(pr.head.ref.startsWith('upgrade/' + component + '-'), 'wrong upgrade branch');
    const run = api('/actions/workflows/validation.yml/runs?event=pull_request&status=completed&head_sha=' + head +
        '&branch=' + encodeURIComponent(pr.head.ref) + '&per_page=1').workflow_runs[0];
    assert.equal(run?.head_sha, head, 'no validation for this commit');
    assert.equal(run.head_repository.full_name, repo);
    assert.equal(run.head_branch, pr.head.ref);
    assert.equal(run.conclusion, 'success', 'validation did not pass');
    assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0, 'invalid validation attempt');
    const jobs = api('/actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs').jobs;
    assert.ok(jobs.some(j => j.name === 'Project Validation' && j.head_sha === head && j.conclusion === 'success'),
        'missing successful Project Validation');
    const patches = git('ls-tree', '-r', '--name-only', head, '--', 'patches', 'ci/download.patch')
        .trim().split('\n').filter(Boolean);
    return {
        pr: pr.number, mode: MODE, component, base_sha: base, candidate_sha: head,
        candidate_tree: git('rev-parse', head + '^{tree}').trim(), pins,
        patch_sha256: Object.fromEntries(patches.map(path => [path, patchDigest(head + ':' + path)])),
        validation_run: run.id, validation_attempt: run.run_attempt,
    };
}

function draft(env, api = github) {
    const { GITHUB_RUN_ID: run, ARTIFACT_ID: artifact, EXPECTED, MODE, CANDIDATE_SHA: head } = env;
    assert.match(run, number);
    assert.match(artifact, number);
    assert.match(EXPECTED, /^[0-9a-f]{64}$/);
    const snapshot = JSON.parse(env.SNAPSHOT);
    assert.equal(snapshot.candidate_sha, head);
    const dir = 'tmp/release';
    const manifest = fs.readFileSync(dir + '/SHA256SUMS');
    assert.equal(digest(manifest), EXPECTED);
    const info = JSON.parse(fs.readFileSync(dir + '/build-info.json', 'utf8'));
    assert.equal(info.commit, head);
    assert.equal(info.mode, MODE);
    assert.equal(info.sing_box_version, snapshot.pins.sing_box.version + '-zxsec-' + head.slice(0, 12));
    for (const [name, pin] of Object.entries(snapshot.pins)) {
        for (const [key, value] of Object.entries(pin)) assert.equal(info.versions[name][key], value);
    }
    assert.deepEqual(resolve(env, api), snapshot, 'candidate or validation changed');
    const release = JSON.parse(execFileSync('bash', ['ci/draft.sh', dir], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...env, GITHUB_SHA: head, CANDIDATE_PR: env.PR },
    }));
    assert.equal(release.tag_name, `g7615av5-${MODE}-${run}`);
    assert.ok(Number.isSafeInteger(release.id) && release.id > 0);
    assert.deepEqual(resolve(env, api), snapshot, 'candidate changed during upload');
    const report = {
        schema: 2, ...snapshot, build_run_id: run, build_attempt: env.GITHUB_RUN_ATTEMPT,
        artifact_id: artifact, release_id: release.id, tag: release.tag_name,
        asset_ids: release.asset_ids,
        manifest_sha256: EXPECTED, versions: info.versions,
        files: Object.fromEntries(manifest.toString().trimEnd().split('\n').map(line => [line.slice(66), line.slice(0, 64)])),
        hardware_acceptance: 'pending',
    };
    fs.writeFileSync('tmp/validation-report.json', JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY,
        `[验收用草稿](${release.html_url}) · Artifact ${artifact} · 等待实机验收\n`);
}

module.exports = { resolve, draft, snapshot, repo, sha, number, digest, git, github, upgrade };
if (require.main === module) {
    const env = process.env;
    if (process.argv[2] === 'resolve') {
        const snapshot = resolve(env);
        fs.appendFileSync(env.GITHUB_OUTPUT,
            `head=${snapshot.candidate_sha}\nsnapshot=${JSON.stringify(snapshot)}\n`);
        fs.appendFileSync(env.GITHUB_STEP_SUMMARY,
            `### PR #${snapshot.pr} · ${snapshot.mode}\n\n\`\`\`json\n${JSON.stringify(snapshot, null, 2)}\n\`\`\`\n`);
    } else if (process.argv[2] === 'draft') draft(env);
    else throw new Error('expected resolve or draft');
}
