'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { summarize, parseReply } = require('../ci/copilot-summary.cjs');

const versions = { zwrt: { commit: 'a'.repeat(40) }, sing_box: { commit: 'b'.repeat(40), version: '1.2.3' } };
const led = { topic: '电源灯', text: '新增双色电源灯节点。', refs: ['Z1'] };
const dns = { topic: '解析', text: '修复 DNS 缓存。', refs: ['S1'] };
const answer = { zwrt: [led], sing_box: [dns] };
const firmware = 'https://github.com/fxfall/ZWRT/commit/' + versions.zwrt.commit;
const core = 'https://github.com/SagerNet/sing-box/releases/tag/v1.2.3';
const other = { subject: 'G100L panel keys', message: 'G100L panel keys', url: 'https://example.invalid/other' };
const load = key => key === 'zwrt' ? [other, {
    subject: 'G7615AV5 dual-colour LED', url: firmware,
    message: 'G7615AV5 dual-colour LED\nhttps://example.invalid/log\nSigned-off-by: Author <mail@example.invalid>',
}] : [{ subject: 'fix DNS cache', message: 'fix DNS cache', url: core }];

test('one prompt covers both components and links only to supplied evidence', () => {
    const prompts = [];
    const result = summarize('full', '12', versions, [], text => {
        prompts.push(text);
        return answer;
    }, load);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /dual-colour LED/);
    assert.match(prompts[0], /fix DNS cache/);
    assert.doesNotMatch(prompts[0], /G100L panel keys|example\.invalid|Signed-off-by/);
    assert.deepEqual(result, {
        zwrt: { from: null, to: versions.zwrt.commit, details: '- **电源灯** 新增双色电源灯节点。 [Z1](' + firmware + ')' },
        sing_box: { from: null, to: versions.sing_box.commit, details: '- **解析** 修复 DNS 缓存。 [S1](' + core + ')' },
    });
});

test('standalone builds never fetch or include firmware changes', () => {
    const queried = [];
    const result = summarize('sing-box', '12', versions, [], () => answer, key => {
        queried.push(key);
        return load(key);
    });
    assert.deepEqual(queried, ['sing_box']);
    assert.deepEqual(Object.keys(result), ['sing_box']);
});

test('reject fabricated and cross-component references, unsupported claims and unsafe formatting', () => {
    const zwrt = [
        { ...led, refs: ['Z99'] }, { ...led, refs: ['S1'] },
        { ...led, text: '支持 99 组指示灯。' }, { ...led, text: '修复 G100L 按键。' },
        { ...led, topic: '[链接](https://example.invalid)' }, { ...led, text: '正文\n## 额外标题' },
        { ...led, text: '通知 @everyone' }, { ...led, text: '<img src=x>图片' },
    ];
    const result = summarize('full', '12', versions, [], () => ({ ...answer, zwrt }), load);
    assert.deepEqual(Object.keys(result), ['sing_box']);
    assert.match(result.sing_box.details, /修复 DNS 缓存/);
});

test('an upstream outage leaves the other component usable and empty evidence skips Copilot', t => {
    t.mock.method(console, 'error', () => {});
    let calls = 0;
    const invoke = () => { calls++; return answer; };
    const result = summarize('full', '12', versions, [], invoke, key => {
        if (key === 'zwrt') throw new Error('upstream offline');
        return load(key);
    });
    assert.deepEqual(Object.keys(result), ['sing_box']);
    assert.equal(calls, 1);
    assert.deepEqual(summarize('full', '12', versions, [], invoke, key => key === 'zwrt' ? [other] : []), {});
    assert.equal(calls, 1);
});

test('a model timeout falls back without retrying', t => {
    t.mock.method(console, 'error', () => {});
    let calls = 0;
    const result = summarize('full', '12', versions, [], () => {
        calls++;
        throw new Error('ETIMEDOUT');
    }, load);
    assert.deepEqual(result, {});
    assert.equal(calls, 1);
});

test('discard auto-links in either field without losing supported bullets', () => {
    const sing_box = [
        { ...dns, text: '修复解析器，参见 ftp://files.example.org/pkg' },
        { ...dns, topic: 'ftp://example.org' },
        dns,
    ];
    const result = summarize('sing-box', '12', versions, [], () => ({ sing_box }), load);
    assert.equal(result.sing_box.details, '- **解析** 修复 DNS 缓存。 [S1](' + core + ')');
});

test('do not turn a comment into a repartition, attenuation into a setting or 18 into 8', () => {
    const rows = ['fix flash offset in a layout comment', 'cross-floor slab attenuation', '18 bridges']
        .map(subject => ({ subject, message: subject, url: firmware }));
    const items = [
        { topic: '闪存', text: '调整闪存分区布局。', refs: ['Z1'] },
        { topic: '热力图', text: '支持楼层衰减设置。', refs: ['Z2'] },
        { topic: '桥接', text: '最多支持 8 个桥。', refs: ['Z3'] },
        { topic: '闪存', text: '修正闪存布局注释。', refs: ['Z1'] },
    ];
    const result = summarize('full', '12', versions, [], () => ({ zwrt: items }), () => rows);
    assert.equal(result.zwrt.details, '- **闪存** 修正闪存布局注释。 [Z1](' + firmware + ')');
});

test('read the final assistant response from JSONL and reject missing or malformed content', () => {
    const message = content => JSON.stringify({ type: 'assistant.message', data: { content } });
    const reply = JSON.stringify(answer);
    const result = JSON.stringify({ type: 'result', data: { content: '{}' } });
    assert.deepEqual(parseReply([message('处理中'), message('```json\n' + reply + '\n```'), result].join('\n')), answer);
    assert.deepEqual(parseReply(message(reply)), answer);
    assert.throws(() => parseReply(result));
    assert.throws(() => parseReply(message('invalid')));
});
