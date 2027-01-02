'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { stable } = require('./upstream.cjs');
const { MODE, GITHUB_SHA: sha, GITHUB_RUN_ID: run, GITHUB_RUN_NUMBER: number, GITHUB_REPOSITORY: repo } = process.env;
const full = MODE === 'full';
const url = `https://github.com/${repo}`;
const info = JSON.parse(fs.readFileSync('build-info.json', 'utf8'));
const releases = JSON.parse(fs.readFileSync(0, 'utf8'));
const { sing_box, zwrt, dashboard, go, zig } = info.versions;
const code = s => '`' + s.replaceAll('`', '｀') + '`';
const commit = (source, hash) => `[${hash.slice(0, 12)}](https://github.com/${source}/commit/${hash})`;

assert.equal(repo, 'trouvai11e/zwrt-sing-box-g7615av5-build');
assert.equal(info.commit, sha);
assert.equal(info.mode, MODE);
assert.equal(info.target, 'zte_g7615av5');
const version = stable(sing_box.version);
assert.equal(info.sing_box_version, `${version}-zxsec-${sha.slice(0, 12)}`);
for (const src of [sing_box, zwrt, dashboard]) assert.match(src.commit, /^[0-9a-f]{40}$/);
for (const tool of [go, zig]) assert.match(tool.version, /^\d+\.\d+\.\d+$/);
if (full) {
    assert.match(info.zwrt_release, /^[a-zA-Z0-9.+_-]+$/);
    assert.match(info.zwrt_revision, /^r[1-9]\d*-[0-9a-f]{10,40}$/);
    assert.ok(zwrt.commit.startsWith(info.zwrt_revision.split('-')[1]));
}

function downloadVersions(tag) {
    if (releases.find(r => r.tag_name === tag)?.has_build_info === false) return;
    try {
        assert.ok(process.env.GH_TOKEN);
        const prior = JSON.parse(execFileSync('gh', ['release', 'download', tag, '--pattern',
            'build-info.json', '-O', '-', '--repo', repo], { timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] }));
        assert.equal(prior.mode, MODE);
        assert.equal(prior.target, info.target);
        stable(prior.versions.sing_box.version);
        for (const pin of [prior.versions.sing_box, prior.versions.zwrt]) assert.match(pin.commit, /^[0-9a-f]{40}$/);
        return prior.versions;
    } catch {
        if (process.env.PUBLISH !== undefined) throw new Error('无法核验上一正式版上游版本。');
        console.error('无法读取上一正式版的上游版本记录。');
    }
}

function previousRelease() {
    const prefix = `g7615av5-${MODE}-`;
    let previous = 0;
    for (const r of releases) {
        if (r.draft !== false || r.prerelease !== false || !r.published_at || !r.tag_name.startsWith(prefix)) continue;
        const id = r.tag_name.slice(prefix.length);
        if (/^[1-9]\d{0,14}$/.test(id) && +id < +run && +id > previous) previous = +id;
    }
    return previous ? prefix + previous : undefined;
}

const tag = previousRelease();
const previousVersions = tag && downloadVersions(tag);
function changes() {
    const git = (...args) => execFileSync('git', args, { cwd: process.argv[2], env: { PATH: process.env.PATH }, encoding: 'utf8' }).trimEnd();
    let base = tag;
    let range = sha;
    if (tag) {
        const ref = 'refs/tags/' + tag;
        range = ref + '..' + sha;
        const merges = git('log', '--first-parent', '--merges', '--reverse', '--no-show-signature', '--format=%H %P %T', range, '--');
        if (merges) {
            const [target, tree] = git('rev-parse', ref + '^{commit}', ref + '^{tree}').split('\n');
            const match = merges.split('\n').map(line => line.split(' ')).find(
                ([, , candidate, mergedTree, extra]) => candidate === target && mergedTree === tree && extra === undefined);
            if (match) {
                base = match[0];
                range = base + '..' + sha;
            }
        }
    }
    const history = git('log', '--first-parent', '--no-show-signature', '-13', '--format=%H %s', range, '--');
    const link = tag
        ? `[与上一同类正式版 ${tag} 比较](${url}/compare/${base}...${sha})`
        : `首次发布此类构建。[查看提交历史](${url}/commits/${sha})`;
    const updates = [];
    if (previousVersions) {
        const compare = (name, source, before, after) => {
            if (before !== after) updates.push('- [' + name + ' 上游差异](https://github.com/' + source +
                '/compare/' + before + '...' + after + ')');
        };
        compare('sing-box', 'SagerNet/sing-box', previousVersions.sing_box.commit, sing_box.commit);
        if (full) compare('ZWRT', 'fxfall/ZWRT', previousVersions.zwrt.commit, zwrt.commit);
    }
    if (!history) return [...updates, '', link, '本项目没有新增提交。'].join('\n');
    const entries = history.split('\n');
    const lines = entries.slice(0, 12).map(line =>
        `- ${commit(repo, line.slice(0, 40))} ${code(line.slice(41, 201))}`);
    if (entries.length > 12) lines.push('', '这里只列出最近 12 条主线提交，完整记录见上方链接。');
    return [...updates, '', link, '', ...lines].join('\n');
}

const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
    .format(new Date()).replaceAll('-', '.');
const title = full
    ? `ZWRT G7615AV5 · ${date} · sing-box v${version} · Build ${number}`
    : `sing-box v${version} ZXSEC · ARM64 · ${date} · Build ${number}`;
const lines = [
    full ? '## 中兴 ZXHN G7615AV5 带 Wi-Fi 版' : '## G7615AV5 独立 sing-box 内核',
    '',
    '| 组件 | 构建版本 |',
    '| --- | --- |',
    `| sing-box | ${code(info.sing_box_version)} · ${commit('SagerNet/sing-box', sing_box.commit)} |`,
    `| 工具链 | Go ${go.version} · Zig ${zig.version} |`,
    `| 构建来源 | ${commit(repo, sha)} · [Actions #${number}](${url}/actions/runs/${run}) |`,
];
if (full) {
    lines.push(
        `| ZWRT | ${info.zwrt_release} ${info.zwrt_revision} · ${commit('fxfall/ZWRT', zwrt.commit)} |`,
        `| 官方离线 Dashboard | ${commit('SagerNet/sing-box-dashboard', dashboard.commit)} |`,
        '', '### 刷机与首次启动', '',
        '- 先核对机型、备份配置并校验 SHA256SUMS。正式升级使用 `sysupgrade.bin`，从旧项目首次迁移请取消「保留配置」。`initramfs.itb` 仅供临时救援。',
        '- 全新安装后主机名为 `Trouvai11e`。LAN1 为 DHCP WAN，电脑直连 LAN2–4，访问 `http://192.168.10.1`，首次登录后立即设置 root 密码。',
        '- `ZWRT-2.4G` 和 `ZWRT-5G` 默认关闭。先设置无线密码，再手动启用。Prism 默认关闭，原生服务需要有效的个人配置。',
        `- NNP 驱动通过 DIRECT_BATCH 更新 direct_ht。接收路径命中时仅增加计数，硬件转发仍需实机验证。微码受[单独的非商业分发条款](https://github.com/fxfall/ZWRT/blob/${zwrt.commit}/package/firmware/zte/LICENSE.nnp-firmware)约束。`
    );
} else {
    lines.push('', '校验 SHA256SUMS 后解压 `sing-box-linux-arm64-zxsec.gz`。本包仅含 ARM64 内核及构建与校验信息，不能作为固件刷写。');
}
lines.push('', '### 本次更新', '', changes(), '',
    `[查看使用说明](${url}/blob/${sha}/README.md) · 上游版本见 ${code('build-info.json')}，附件摘要见 ${code('SHA256SUMS')}。`);
process.stdout.write(JSON.stringify({ title, notes: lines.join('\n'), previousVersions }));
