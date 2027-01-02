'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

function run(command, args) {
    return execFileSync(command, args, {
        encoding: 'utf8', timeout: args.includes('--paginate') ? 120000 : 30000, stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
}

const stablePattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function stable(version) {
    if (typeof version !== 'string' || !stablePattern.test(version))
        throw new Error('expected a stable sing-box version (X.Y.Z)');
    return version;
}

function commit(value) {
    if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value))
        throw new Error('expected a full commit SHA');
    return value;
}

function tagCommit(version, query) {
    const ref = 'refs/tags/v' + stable(version);
    const peeled = ref + '^{}';
    const lines = query('git', ['ls-remote', '--exit-code', '--tags',
        'https://github.com/SagerNet/sing-box.git', ref, peeled]);
    const refs = new Map();
    for (const line of lines.trimEnd().split(/\r?\n/)) {
        const [sha, name, extra] = line.split('\t');
        if (extra !== undefined || (name !== ref && name !== peeled) || refs.has(name))
            throw new Error('unexpected tag response');
        refs.set(name, commit(sha));
    }
    if (!refs.has(ref)) throw new Error('missing sing-box tag');
    // An annotated tag points to a tag object. Its peeled ref identifies the source.
    return refs.get(peeled) ?? refs.get(ref);
}

function check(version, sha, query = run) {
    if (commit(sha) !== tagCommit(version, query)) throw new Error('sing-box tag and locked commit differ');
}

function newer(a, b) {
    const before = stable(b).split('.').map(BigInt);
    const after = stable(a).split('.').map(BigInt);
    const i = after.findIndex((n, index) => n !== before[index]);
    return i !== -1 && after[i] > before[i];
}

function singBox(query = run) {
    const releases = `query($endCursor: String) {
  repository(owner: "SagerNet", name: "sing-box") {
    releases(first: 100, after: $endCursor) {
      nodes { tag_name: tagName draft: isDraft prerelease: isPrerelease }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;
    const rows = query('gh', ['api', 'graphql', '--paginate', '-f', 'query=' + releases,
        '--jq', '.data.repository.releases.nodes[] | @json']);
    let version;
    for (const line of rows.trim().split(/\r?\n/).filter(Boolean)) {
        const { draft, prerelease, tag_name: tag } = JSON.parse(line);
        if (draft !== false || prerelease !== false || typeof tag !== 'string' || !tag.startsWith('v')) continue;
        const candidate = tag.slice(1);
        if (stablePattern.test(candidate) && (!version || newer(candidate, version))) version = candidate;
    }
    return { version: stable(version), commit: tagCommit(version, query) };
}

function zwrt(query = run) {
    // Read the default branch and its commit from the same Git advertisement.
    const head = query('git', ['ls-remote', '--symref', '--exit-code', 'https://github.com/fxfall/ZWRT.git', 'HEAD']);
    const match = /^ref: refs\/heads\/(\S+)\tHEAD\r?\n([0-9a-f]{40})\tHEAD\r?\n?$/.exec(head);
    if (!match) throw new Error('cannot resolve ZWRT default branch and HEAD');
    return { branch: match[1], commit: match[2] };
}

function discover(query = run) {
    return { sing_box: singBox(query), zwrt: zwrt(query) };
}

function lockFile(text, replacements = {}) {
    let section;
    const pins = {};
    const lines = text.split('\n').map(line => {
        if (/^\s*(#|$)/.test(line)) return line;
        const header = /^\[([a-z_]+)\]$/.exec(line);
        if (header) {
            section = header[1];
            assert.ok(!(section in pins), 'duplicate lock section');
            pins[section] = {};
            return line;
        }
        const [, key, value] = /^([a-z0-9_]+) = "([^"]+)"$/.exec(line) || [];
        assert.ok(section && key && !(key in pins[section]), 'invalid lock entry');
        pins[section][key] = value;
        const next = replacements[section]?.[key];
        return next === undefined ? line : key + ' = "' + next + '"';
    });
    return { pins, lock: lines.join('\n') };
}

const parseLock = text => lockFile(text).pins;

function ahead(before, after, query = run) {
    if (commit(before) === commit(after)) return;
    const url = 'repos/fxfall/ZWRT/compare/' + before + '...' + after + '?per_page=1';
    assert.equal(query('gh', ['api', url, '--jq', '.status']).trim(), 'ahead', 'ZWRT history diverged or rewound');
}

function plan({ GITHUB_EVENT_NAME, SOURCE, MODE }, lock, previous, query = run) {
    const manual = GITHUB_EVENT_NAME === 'workflow_dispatch';
    assert.ok(manual || (GITHUB_EVENT_NAME === 'schedule' && MODE === 'full' && SOURCE === 'latest'));
    assert.ok(['full', 'sing-box'].includes(MODE));
    if (SOURCE === 'pinned') return { build: true, lock };
    assert.equal(SOURCE, 'latest');
    const pins = parseLock(lock);
    const floors = previous ? [pins, previous] : [pins];
    let core = singBox(query);
    for (const { sing_box: pin } of floors) {
        commit(pin.commit);
        if (pin.version === core.version) assert.equal(core.commit, pin.commit, 'release tag moved');
        else if (newer(pin.version, core.version)) {
            check(pin.version, pin.commit, query);
            core = { version: pin.version, commit: pin.commit };
        }
    }
    const target = { sing_box: core };
    if (MODE === 'full') {
        const head = zwrt(query).commit;
        for (const base of new Set(floors.map(v => v.zwrt.commit))) ahead(base, head, query);
        target.zwrt = { commit: head };
    }
    const build = manual || !previous || core.version !== previous.sing_box.version ||
        target.zwrt.commit !== previous.zwrt.commit;
    return { build, lock: lockFile(lock, target).lock };
}

const repo = 'trouvai11e/zwrt-sing-box-g7615av5-build';

function previous(api) {
    for (let page = 1; ; page++) {
        const { artifacts } = api('/actions/artifacts?name=build-record&per_page=100&page=' + page);
        for (const a of artifacts) {
            if (a.expired || a.name !== 'build-record') continue;
            const run = api('/actions/runs/' + a.workflow_run.id);
            if (run.head_repository?.full_name === repo && run.head_branch === 'main' &&
                run.path === '.github/workflows/build.yml' && ['schedule', 'workflow_dispatch'].includes(run.event) &&
                run.status === 'completed' && run.conclusion === 'success') {
                return { run: run.id, artifact: a.id, attempt: run.run_attempt, sha: run.head_sha };
            }
        }
        if (artifacts.length < 100) break;
    }
    for (let page = 1; ; page++) {
        const batch = api('/releases?per_page=100&page=' + page);
        for (const r of batch) {
            if (r.draft || r.prerelease || !/^g7615av5-full-\d+$/.test(r.tag_name)) continue;
            const info = r.assets.find(a => a.name === 'build-info.json');
            if (info?.digest) return { asset: info.id, digest: info.digest };
        }
        if (batch.length < 100) return;
    }
}

function verifyPrevious(record, origin) {
    assert.equal(record.mode, 'full');
    if (!origin.run) return;
    assert.equal(record.schema, 1);
    assert.equal(record.source, 'latest');
    assert.equal(record.build_run_id, String(origin.run));
    assert.equal(record.build_attempt, String(origin.attempt));
    assert.equal(record.commit, origin.sha);
}

function resolvePrevious() {
    const get = (path, ...args) => execFileSync('gh', ['api', 'repos/' + repo + path, ...args], { timeout: 30000, maxBuffer: 32 * 1024 * 1024 });
    const prior = previous(path => JSON.parse(get(path)));
    if (!prior) return;
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'origin=' + JSON.stringify(prior) + '\n');
    if (prior.run) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${prior.run}\nartifact=${prior.artifact}\n`);
    } else {
        const bytes = get('/releases/assets/' + prior.asset, '-H', 'Accept: application/octet-stream');
        assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), prior.digest);
        fs.mkdirSync('tmp/previous', { recursive: true });
        fs.writeFileSync('tmp/previous/build-record.json', bytes, { flag: 'wx' });
    }
}

function outputPlan(env) {
    const path = 'tmp/previous/build-record.json';
    let previous;
    if (env.PREVIOUS) {
        const record = JSON.parse(fs.readFileSync(path, 'utf8'));
        verifyPrevious(record, JSON.parse(env.PREVIOUS));
        previous = record.versions;
        assert.ok(previous?.sing_box && previous.zwrt, 'invalid previous build');
    }
    const { build, lock } = plan(env, fs.readFileSync('versions.toml', 'utf8'), previous);
    const digest = createHash('sha256').update(lock).digest('hex');
    fs.appendFileSync(env.GITHUB_OUTPUT, 'build=' + build + '\nlock=' + Buffer.from(lock).toString('base64') +
        '\ndigest=' + digest + '\n');
    console.log(build ? 'Build' : 'No updates', parseLock(lock));
}

module.exports = { stable, check, discover, plan, parseLock, newer, ahead, previous, verifyPrevious };
if (require.main === module) {
    const [command, ...args] = process.argv.slice(2);
    try {
        if (command === 'discover' && !args.length) console.log(JSON.stringify(discover(), null, 2));
        else if (command === 'previous' && !args.length) resolvePrevious();
        else if (command === 'plan' && !args.length) outputPlan(process.env);
        else if (command === 'check' && args.length === 2) check(...args);
        else throw new Error('usage: node ci/upstream.cjs discover | previous | plan | check VERSION COMMIT');
    } catch (error) {
        console.error('upstream:', error.message);
        process.exitCode = 1;
    }
}
