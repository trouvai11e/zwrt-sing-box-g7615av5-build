'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { reclaim, requireSpace, pressure, hasMount } = require('../ci/runner.cjs');

const repo = 'trouvai11e/zwrt-sing-box-g7615av5-build';
const env = {
    GITHUB_ACTIONS: 'true', HOSTED: 'github-hosted', RUNNER_OS: 'Linux', VISIBILITY: 'public',
    GITHUB_REPOSITORY: repo, MODE: 'full', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: repo + '/.github/workflows/build.yml@refs/heads/main',
};

test('scheduled builds use the same hosted runner restrictions', () => {
    const scheduled = { ...env, GITHUB_EVENT_NAME: 'schedule' };
    const paths = [];
    reclaim(scheduled, () => 0, path => paths.push(path));
    assert.ok(paths.length);
    reclaim({ ...scheduled, GITHUB_WORKFLOW_REF: 'unrelated' }, () => 0, () => assert.fail());
});

test('only approved hosted full runs are eligible for cleanup', () => {
    for (const key of Object.keys(env)) {
        reclaim({ ...env, [key]: 'unexpected' }, () => 0, () => assert.fail(key));
    }
});

test('skip cleanup with enough space, recheck between fixed SDK paths', () => {
    const called = [];
    reclaim(env, () => 40 * 1024, path => called.push(path));
    assert.deepEqual(called, []);
    reclaim(env, () => 40 * 1024 - 2 + called.length, path => called.push(path));
    assert.deepEqual(called, ['/usr/local/lib/android/sdk', '/usr/share/dotnet']);
    const all = [];
    reclaim(env, () => 0, path => all.push(path));
    assert.deepEqual(all, [...called, '/opt/ghc', '/usr/local/.ghcup', '/usr/share/swift']);
});

test('stop before building on low space and distinguish warning from emergency', () => {
    requireSpace(28 * 1024);
    assert.throws(() => requireSpace(28 * 1024 - 1));
    assert.equal(pressure(5 * 1024), false);
    assert.equal(pressure(5 * 1024 - 1), true);
    assert.equal(pressure(2 * 1024), true);
    assert.throws(() => pressure(2 * 1024 - 1));
});

function workspace(t) {
    fs.mkdirSync('tmp', { recursive: true });
    const dir = fs.mkdtempSync(process.cwd() + '/tmp/runner-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test('protect escaped mount points and their parents, not siblings', () => {
    const table = '36 31 0:32 / /opt/SDK\\040one/tmp\\134cache rw - tmpfs tmpfs rw\n';
    assert.equal(hasMount('/opt/SDK one/tmp\\cache', table), true);
    assert.equal(hasMount('/opt/SDK one', table), true);
    assert.equal(hasMount('/opt/SDK', table), false);
});

test('resource sampling requires an absolute temporary directory', t => {
    const dir = workspace(t);
    fs.mkdirSync(dir + '/undefined');
    for (const temp of [undefined, '.', dir + '/missing']) {
        const result = spawnSync(process.execPath, [require.resolve('../ci/runner.cjs'), 'sample', 'Build'], {
            cwd: dir, env: { RUNNER_TEMP: temp }, encoding: 'utf8',
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /RUNNER_TEMP/);
    }
});

test('record zero used swap when meminfo omits swap counters', t => {
    const dir = workspace(t);
    const preload = dir + '/meminfo.cjs';
    fs.writeFileSync(preload, `
        const fs = require('node:fs');
        const read = fs.readFileSync;
        fs.readFileSync = (path, ...args) => path === '/proc/meminfo'
            ? 'MemTotal: 8192 kB\\nMemAvailable: 2048 kB\\n' : read(path, ...args);
    `);
    const result = spawnSync(process.execPath, ['-r', preload, require.resolve('../ci/runner.cjs'), 'sample', 'Build'], {
        cwd: dir, env: { RUNNER_TEMP: dir, GITHUB_RUN_ID: '123' }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const sample = JSON.parse(fs.readFileSync(dir + '/zwrt-space-123.jsonl', 'utf8'));
    assert.equal(sample.ram, 6);
    assert.equal(sample.swap, 0);
});

test('the monitor reports build failure even if final sampling fails, and stops jobs on low disk', t => {
    const dir = workspace(t);
    fs.mkdirSync(dir + '/ci');
    fs.writeFileSync(dir + '/ci/build.sh', 'test "$1" = full || exit 2\necho started\n' +
        'if [ "$CASE" = low ]; then trap "echo stopped; exit 0" TERM; (trap "" TERM; exec sleep 10) & wait; fi\nexit "$CASE"\n');
    const preload = dir + '/fixture.cjs';
    fs.writeFileSync(preload, `
        let first = true;
        require('node:fs').statfsSync = () => {
            if (!first && process.env.CASE === '1') throw new Error('sampling failed');
            const free = first || process.env.CASE !== 'low' ? 40 : 1;
            first = false;
            return { bavail: free, bsize: 1024 ** 3 };
        };
        const timer = global.setInterval;
        global.setInterval = fn => timer(fn, 250);
    `);
    for (const scenario of ['0', '1', 'low']) {
        const result = spawnSync(process.execPath, ['-r', preload, require.resolve('../ci/runner.cjs'), 'build'], {
            cwd: dir, encoding: 'utf8', timeout: 4000,
            env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_RUN_ID: scenario, CASE: scenario },
        });
        assert.ifError(result.error);
        assert.equal(result.status, scenario === '0' ? 0 : 1, result.stderr);
        assert.match(result.stdout, /started/);
        if (scenario === '1') {
            assert.match(result.stderr, /::warning::.*sampling failed/);
        }
        if (scenario === 'low') {
            assert.match(result.stdout, /stopped/);
            const samples = fs.readFileSync(dir + '/zwrt-space-low.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
            assert.ok(samples.some(row => row.stage === 'Build' && row.disk === 1024));
        }
    }
});
