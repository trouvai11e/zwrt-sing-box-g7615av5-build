'use strict';

const { execFileSync } = require('node:child_process');

function run(command, args) {
    return execFileSync(command, args, {
        encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
}

function stable(version) {
    if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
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

function singBox(query = run) {
    const release = JSON.parse(query('gh', ['api', 'repos/SagerNet/sing-box/releases/latest']));
    if (release.draft !== false || release.prerelease !== false ||
        typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v'))
        throw new Error('expected a published stable sing-box release');
    const version = release.tag_name.slice(1);
    return { version, commit: tagCommit(version, query) };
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

module.exports = { stable, check, discover, singBox, zwrt };
if (require.main === module) {
    const [command, ...args] = process.argv.slice(2);
    try {
        if (command === 'discover' && !args.length) console.log(JSON.stringify(discover(), null, 2));
        else if (command === 'check' && args.length === 2) check(...args);
        else throw new Error('usage: node ci/upstream.cjs discover | check VERSION COMMIT');
    } catch (error) {
        console.error('upstream:', error.message);
        process.exitCode = 1;
    }
}
