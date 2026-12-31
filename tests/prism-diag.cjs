const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

function element(tag, attrs, children) {
    return { tag, children, addEventListener() {} };
}

class Form {
    section() {
        return { option: () => ({}) };
    }
    async render() {
        return element('form');
    }
}

const load = new Function('view', 'form', 'E', '_', 'api', 'uci', 'dom', 'poll',
    readFileSync(process.argv[2], 'utf8'));
const page = load({ extend: view => view }, { Map: Form }, element, text => text,
    { badge() {} }, { get() {} }, { content() {} }, { add() {} });

async function check(input, logs, report) {
    const view = await page.render(input);
    assert.ok(view.children.some(child => child.tag === 'form'));
    const areas = view.children.flatMap(child => child.children || [])
        .filter(child => child.tag === 'textarea');
    assert.deepEqual(areas.map(area => area.children), [logs, report]);
}

(async () => {
    await check([], '暂无运行日志记录。', '点击上方“重新采集诊断快照”以获取当前运行链路详情。');
    await check([{}, { core_type: 'singbox' }, { logs: 'running' }, { diag: 'ok' }], 'running', 'ok');
    console.log('PASS Prism diagnostics form, logs and report');
})();
