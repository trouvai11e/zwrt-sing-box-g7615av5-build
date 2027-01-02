'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { repo, sha, git, github, upgrade } = require('./candidate.cjs');
const { stable, singBox, zwrt } = require('./upstream.cjs');

function newer(version, old) {
    const before = stable(old).split('.').map(BigInt);
    const after = stable(version).split('.').map(BigInt);
    const i = after.findIndex((n, index) => n !== before[index]);
    return i !== -1 && after[i] > before[i];
}

// Preserve every byte outside the selected section's lock values.
function proposal(component, base, lock, target) {
    assert.match(base, sha);
    assert.ok(['sing-box', 'zwrt'].includes(component));
    const core = component === 'sing-box';
    assert.match(target.commit, sha);
    if (core) stable(target.version);
    const section = core ? 'sing_box' : 'zwrt';
    const old = {};
    let active = false;
    const content = lock.split('\n').map(line => {
        if (line.startsWith('[')) active = line === '[' + section + ']';
        const field = active && /^(version|commit) = "([^"]+)"$/.exec(line);
        if (!field) return line;
        const [, key, value] = field;
        assert.ok(!Object.hasOwn(old, key), 'duplicate lock field');
        old[key] = value;
        return key + ' = "' + target[key] + '"';
    }).join('\n');
    assert.match(old.commit, sha);
    if (core) {
        stable(old.version);
        if (old.version === target.version) assert.equal(old.commit, target.commit, 'release tag moved');
        else if (!newer(target.version, old.version)) return null;
    }
    if (content === lock) return null;
    assert.equal(upgrade(lock, content, 'full').component, component);
    const source = core ? 'SagerNet/sing-box' : 'fxfall/ZWRT';
    const url = 'https://github.com/' + source;
    const label = core ? 'sing-box v' + target.version : 'ZWRT ' + target.commit.slice(0, 12);
    const branch = 'upgrade/' + component + '-' + target.commit.slice(0, 12) + '-' + base.slice(0, 12);
    const title = 'chore: 升级 ' + label;
    const body = [
        '基于 ' + base + '，只更新 versions.toml 中的 ' + section + '。',
        core ? '正式版 v' + old.version + ' → [v' + target.version + '](' + url +
            '/releases/tag/v' + target.version + ')' : '跟进 ZWRT 默认分支。',
        '原提交 ' + old.commit + '\n\n新提交 ' + target.commit,
        '[查看上游差异](' + url + '/compare/' + old.commit + '...' + target.commit + ')',
        '请复核上游差异、补丁兼容性和 Project Validation。若 GitHub 要求批准检查，请先确认本 PR 只改动版本清单。',
        '另获授权后手动运行 Build Candidate。' + (core ? '可先测试独立内核。' : '请选择 full。') +
            '实机验收并获准合并后使用 Create a merge commit。正式发布须另行批准。',
    ].join('\n\n');
    return { component, base, branch, old, content, title, body };
}

function available(plan, api, { afterRef = false } = {}) {
    const { base, component, branch } = plan;
    const tip = api('/git/ref/heads/main').object.sha;
    if (afterRef && tip !== base) return 'main 已前移，当前升级基准已过期。';
    assert.equal(tip, base, 'main advanced');
    for (let page = 1; ; page++) {
        const pulls = api('/pulls?state=open&base=main&per_page=30&page=' + page);
        const existing = pulls.find(p => p.head.repo?.full_name === repo &&
            p.head.ref.startsWith('upgrade/' + component + '-'));
        if (existing) return '已有同类 PR #' + existing.number + '，保留原提交。请检查基准是否仍为当前 main。';
        if (pulls.length < 30) break;
    }
    const head = encodeURIComponent(repo.split('/')[0] + ':' + branch);
    const prior = api('/pulls?state=all&base=main&head=' + head + '&per_page=1');
    if (prior.length) return '同一基准和目标已有 PR #' + prior[0].number + '，不重复创建。';
    return '';
}

function post(path, data) {
    return JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + path, '--method', 'POST', '--input', '-'],
        { input: JSON.stringify(data), encoding: 'utf8', timeout: 30000 }));
}

function rollbackBranch(ref, expected) {
    assert.match(ref, /^refs\/heads\/upgrade\/(sing-box|zwrt)-[0-9a-f]{12}-[0-9a-f]{12}$/);
    assert.match(expected, sha);
    execFileSync('git', [
        '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
        'push', '--force-with-lease=' + ref + ':' + expected, 'https://github.com/' + repo + '.git', ':' + ref,
    ], { timeout: 30000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

function open(plan, api = github, create = post, rollback = rollbackBranch) {
    const reason = available(plan, api);
    if (reason) return { message: reason };
    const { base, branch, title, body, content } = plan;
    const parent = api('/git/commits/' + base);
    const tree = create('/git/trees', {
        base_tree: parent.tree.sha, tree: [{ path: 'versions.toml', mode: '100644', type: 'blob', content }],
    });
    assert.match(tree.sha, sha);
    const ref = 'refs/heads/' + branch;
    const existing = api('/git/matching-refs/heads/' + branch).find(r => r.ref === ref);
    let head;
    if (existing) {
        // A prior request may have stopped between branch creation and PR creation.
        head = existing.object.sha;
        assert.match(head, sha);
        const commit = api('/git/commits/' + head);
        assert.deepEqual(commit.parents.map(p => p.sha), [base], 'unexpected branch parent');
        assert.equal(commit.tree.sha, tree.sha, 'existing branch has different content');
    } else {
        head = create('/git/commits', { message: title, tree: tree.sha, parents: [base] }).sha;
        assert.match(head, sha);
        const conflict = available(plan, api);
        if (conflict) return { message: conflict };
        assert.equal(create('/git/refs', { ref, sha: head }).object.sha, head);
    }
    assert.equal(api('/git/ref/heads/' + branch).object.sha, head, 'upgrade branch moved');
    const conflict = available(plan, api, { afterRef: true });
    if (conflict) {
        const source = encodeURIComponent(repo.split('/')[0] + ':' + branch);
        if (existing || api('/pulls?state=all&head=' + source + '&per_page=1').length !== 0) {
            return { message: conflict + ' 已保留分支 ' + branch + '。' };
        }
        rollback(ref, head);
        return { message: conflict + ' 已撤回本次新建分支 ' + branch + '。' };
    }
    const pr = create('/pulls', { title, body, head: branch, base: 'main' });
    assert.equal(pr.head.sha, head);
    assert.equal(pr.head.repo.full_name, repo);
    assert.equal(pr.base.sha, base);
    return { head, message: '已创建 PR #' + pr.number + '，准备只读验证 ' + head };
}

function ahead(before, after) {
    const path = 'repos/fxfall/ZWRT/compare/' + before + '...' + after + '?per_page=1';
    const status = execFileSync('gh', ['api', path, '--jq', '.status'], { encoding: 'utf8', timeout: 30000 });
    assert.equal(status.trim(), 'ahead', 'ZWRT history diverged or moved backwards');
}

function main(command, env) {
    const { COMPONENT: component, GITHUB_SHA: base } = env;
    assert.equal(env.GITHUB_REPOSITORY, repo);
    assert.equal(env.GITHUB_REF, 'refs/heads/main');
    assert.ok(['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME));
    assert.equal(git('rev-parse', 'HEAD').trim(), base);
    const lock = git('show', 'HEAD:versions.toml');
    const summary = message => fs.appendFileSync(env.GITHUB_STEP_SUMMARY, '### ' + component + '\n\n' + message + '\n');
    const output = (key, value) => fs.appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
    assert.ok(command === 'plan' || command === 'open', 'expected plan or open');
    if (command === 'open') assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'start a new update run');
    const target = component === 'sing-box' ? singBox() : { commit: zwrt().commit };
    if (command === 'open') assert.deepEqual(target, JSON.parse(env.TARGET), 'upstream target changed');
    const plan = proposal(component, base, lock, target);
    if (!plan) {
        assert.equal(command, 'plan', 'no change');
        return summary('上游没有可用更新，保留当前版本。');
    }
    if (component === 'zwrt') ahead(plan.old.commit, target.commit);
    if (command === 'plan') {
        const reason = available(plan, github);
        summary(plan.body + (reason ? '\n\n' + reason : '\n\n建议分支 ' + plan.branch));
        if (!reason) output('target', JSON.stringify(target));
    } else {
        const result = open(plan);
        summary(result.message);
        if (result.head) output('head', result.head);
    }
}

module.exports = { proposal, available, open };
if (require.main === module) main(process.argv[2], process.env);
