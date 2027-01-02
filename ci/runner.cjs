'use strict';

const fs = require('node:fs');
const { isAbsolute } = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');

const repo = 'trouvai11e/zwrt-sing-box-g7615av5-build';
const tools = ['/usr/local/lib/android/sdk', '/usr/share/dotnet', '/opt/ghc', '/usr/local/.ghcup', '/usr/share/swift'];
const GiB = 1024; // Measurements below are in MiB.

function reclaim(env, available, remove) {
    const allowed = ['build', 'candidate'].map(name => repo + '/.github/workflows/' + name + '.yml@refs/heads/main');
    if (env.GITHUB_ACTIONS !== 'true' || env.HOSTED !== 'github-hosted' || env.RUNNER_OS !== 'Linux' ||
        env.VISIBILITY !== 'public' || env.GITHUB_REPOSITORY !== repo || env.MODE !== 'full' ||
        env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main' ||
        !allowed.includes(env.GITHUB_WORKFLOW_REF)) return;
    for (const dir of tools) {
        if (available() >= 40 * GiB) break;
        remove(dir);
    }
}

function requireSpace(free) {
    if (free < 28 * GiB) throw new Error('less than 28 GiB available after cache restore');
}

function pressure(disk) {
    if (disk < 2 * GiB) throw new Error('less than 2 GiB free, stopping the firmware build');
    return disk < 5 * GiB;
}

function freeDisk() {
    const { bavail, bsize } = fs.statfsSync('.');
    return Math.floor(bavail * bsize / 1048576);
}

function summary(line) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n');
}

function hasMount(dir, table) {
    return table.split('\n').some(row => {
        const path = row.split(' ')[4]?.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
        return path === dir || path?.startsWith(dir + '/');
    });
}

function removeTool(dir) {
    if (!fs.existsSync(dir) || fs.realpathSync(dir) !== dir || !fs.statSync(dir).isDirectory()) return;
    if (hasMount(dir, fs.readFileSync('/proc/self/mountinfo', 'utf8'))) return;
    const before = freeDisk();
    execFileSync('sudo', ['rm', '-rf', '--one-file-system', '--', dir], { stdio: 'inherit' });
    summary(`Reclaimed ${freeDisk() - before} MiB from ${dir}`);
}

const stats = process.env.RUNNER_TEMP + '/zwrt-space-' + process.env.GITHUB_RUN_ID + '.jsonl';
function sample(stage) {
    const mem = Object.fromEntries([...fs.readFileSync('/proc/meminfo', 'utf8')
        .matchAll(/^(MemTotal|MemAvailable|SwapTotal|SwapFree):\s+(\d+)/gm)].map(m => [m[1], Number(m[2])]));
    const disk = freeDisk();
    const ram = Math.floor((mem.MemTotal - mem.MemAvailable) / 1024);
    const swap = mem.SwapTotal == null || mem.SwapFree == null ? 0 : Math.floor((mem.SwapTotal - mem.SwapFree) / 1024);
    const time = new Date().toISOString().slice(11, 19);
    const workspace = stage === 'Build' ? null : parseInt(execFileSync('du', ['-sm', '.'], { encoding: 'utf8' }), 10);
    fs.appendFileSync(stats, JSON.stringify({ stage, time, disk, ram, swap, workspace }) + '\n');
    return disk;
}

function report() {
    sample('Archives');
    const rows = fs.readFileSync(stats, 'utf8').trim().split('\n').map(row => JSON.parse(row));
    summary('### Sampled resources (MiB)\n\n| UTC | Stage | Free disk | Workspace | Used RAM | Used swap |\n|---|---|---:|---:|---:|---:|');
    for (const r of rows.filter(r => r.stage !== 'Build')) {
        summary(`| ${r.time} | ${r.stage} | ${r.disk} | ${r.workspace} | ${r.ram} | ${r.swap} |`);
    }
    summary(`\nMinimum free disk ${Math.min(...rows.map(r => r.disk))} MiB, peak used RAM ${Math.max(...rows.map(r => r.ram))} MiB, peak swap ${Math.max(...rows.map(r => r.swap))} MiB`);
}

async function build() {
    requireSpace(sample('Start'));
    const child = spawn('bash', ['ci/build.sh', 'full'], {
        detached: true, stdio: 'inherit', env: { ...process.env, ZWRT_SAMPLE_STAGES: '1' },
    });
    let warned = false;
    let killTimer;
    function signal(name) {
        try { return process.kill(-child.pid, name); }
        catch (error) {
            if (error.code !== 'ESRCH') console.error('::error::' + error.message);
            return false;
        }
    }
    function stop() {
        if (killTimer || !child.pid) return;
        signal('SIGTERM');
        killTimer = setTimeout(() => signal('SIGKILL'), 5000).unref();
    }
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    const timer = setInterval(() => {
        try {
            if (pressure(sample('Build')) && !warned) {
                console.warn('::warning::Less than 5 GiB left in firmware workspace');
                warned = true;
            }
        } catch (err) {
            console.error('::error::' + err.message);
            stop();
        }
    }, 10000);
    try {
        const [code] = await once(child, 'exit');
        if (killTimer || code !== 0) throw new Error('firmware build failed or stopped');
    } finally {
        clearInterval(timer);
        clearTimeout(killTimer);
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
        if (killTimer && signal(0)) signal('SIGKILL');
        try { sample('Build finished'); }
        catch (err) { console.warn('::warning::' + err.message); }
    }
}

module.exports = { reclaim, requireSpace, pressure, hasMount };
if (require.main === module) {
    const temp = process.env.RUNNER_TEMP;
    if (!temp || !isAbsolute(temp) || !fs.statSync(temp, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error('RUNNER_TEMP must be an existing absolute directory');
    }
    switch (process.argv[2]) {
    case 'sample': sample(process.argv[3]); break;
    case 'prepare': reclaim(process.env, freeDisk, removeTool); sample('Before cache'); break;
    case 'capacity': requireSpace(sample('After cache')); break;
    case 'build': build().catch(err => { console.error(err); process.exitCode = 1; }); break;
    case 'report': report(); break;
    default: throw new Error('unknown runner command');
    }
}
