import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requiredAssetLiterals, validateAssetTextRewrite } from '../lib/core/asset-text.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-asset-text-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');
fs.writeFileSync(process.env.IC_CONFIG, '{}');
let W, H;
before(async () => {
  W = await import('../lib/core/asset-image-work.js');
  H = await import('../lib/core/h3-thread.js');
});
const requirement = '手机好友页，姓名与按钮以声明为准，不画付款二维码。\n【画面文字逐字清单】["韩子骁","添加到通讯录","余额：￥0.00"]';
const row = { kind: 'prop', name: '客人手机界面', requirement };
const template = fs.readFileSync(new URL('../skills/asset-image/references/派单模板.md', import.meta.url), 'utf8');
const options = { step: 'main', round: 1, kind: 'prop', outFile: 'workspace/ic_out/ui.png' };

test('only explicit literal declarations are checked; names and narrative quotes do not authorize text', () => {
  assert.deepEqual(requiredAssetLiterals('【IC 单张资产 r1】只做这一张：「UI屏幕文字：“猜个名字”」。\n【要画什么】黑屏手机，无文字。'), []);
  assert.deepEqual(requiredAssetLiterals('【要画什么】角色名叫“韩子骁”，眼镜男。'), []);
  assert.deepEqual(requiredAssetLiterals('屏幕文字：“韩子骁”、“添加到通讯录”。不要额外标签。'), ['韩子骁', '添加到通讯录']);
  assert.deepEqual(requiredAssetLiterals(requirement), ['韩子骁', '添加到通讯录', '余额：￥0.00']);
  assert.throws(() => validateAssetTextRewrite('韩子骁 添加到通讯录 余额: ¥0.00', requirement), { code: 'ASSET_TEXT_LOST' });
});

test('native template, fallback and cached old template preserve the same literal rule', () => {
  for (const t of ['', template, '【名称】{名称}\n【要画什么】{要画什么}\n图上不写任何文字。', '{名称}\n【要画什么】{要画什么}']) {
    const text = W.buildDispatchText(row, { ...options, template: t });
    assert.doesNotMatch(text, /图上不写任何文字|不写任何画面里的文字/);
    assert.match(text, /逐字保留原语言/);
    assert.match(text, /禁止额外字幕、水印、流程字/);
    assert.deepEqual(requiredAssetLiterals(text), ['韩子骁', '添加到通讯录', '余额：￥0.00']);
    assert.match(text, /没有明确文字要求时不添字/);
  }
  const revise = W.buildReviseText(row, { ...options, round: 2, note: '只修手机透视，保留正确屏幕文字。' });
  assert.deepEqual(requiredAssetLiterals(revise), ['韩子骁', '添加到通讯录', '余额：￥0.00']);
});

test('character/scene without explicit text keeps prohibition on extra text; UI name alone adds no literal', () => {
  for (const kind of ['character', 'scene', 'prop']) {
    const text = W.buildDispatchText({ kind, name: 'UI屏幕人物', requirement: '原样保留外观，不增加道具。' }, { ...options, kind });
    assert.deepEqual(requiredAssetLiterals(text), []);
    assert.match(H.promptRequest(text, { kind }), /没有明确文字要求时不添字/);
    assert.match(H.promptRequest(text, { kind }), /仅名称含 UI\/屏幕不代表允许猜写内容/);
  }
});

test('H3 rewrite dropping or translating declared text fails before upload or generation', async () => {
  const text = W.buildDispatchText(row, options);
  for (const content of ['A phone showing Han Zixiao, Add to contacts, Balance 0.00.', 'A phone showing 韩子骁 and 添加到通讯录.']) {
    let calls = 0;
    await assert.rejects(H.h3Render({ text, outFile: 'workspace/ic_out/missing.png', kind: 'prop' }, {
      cfg: {}, chat: async () => ({ content }),
      uploadTaskInput: async () => { calls++; }, generateTask: async () => { calls++; },
    }), { code: 'ASSET_TEXT_LOST' });
    assert.equal(calls, 0);
    assert.equal(H.h3Has('workspace/ic_out/missing.png'), false);
  }
});

test('native dispatch through mocked H3 rewrite sends exact literals into generation workflow and saved prompt', async () => {
  const text = W.buildDispatchText(row, { ...options, template });
  const prompt = 'A realistic phone showing exact Chinese text: 韩子骁, 添加到通讯录, 余额：￥0.00. No extra captions or watermarks.';
  let generated;
  const result = await H.h3Render({ text, outFile: options.outFile, kind: 'prop' }, {
    cfg: {},
    chat: async (messages) => {
      assert.match(messages[0].content, /原语言/);
      assert.match(messages[1].content, /不能翻译成英文/);
      for (const literal of requiredAssetLiterals(requirement)) assert.ok(messages[1].content.includes(literal));
      return { content: prompt };
    },
    generateTask: async (_cfg, workflow) => { generated = workflow; return { outputs: [{ filename: 'mock.png' }] }; },
    downloadTaskOutput: async () => Buffer.from('mock image output; no media generation'),
  });
  assert.ok(Object.values(generated).some((n) => Object.values(n.inputs || {}).includes(prompt)));
  assert.equal(result.prompt, prompt);
  assert.equal(fs.readFileSync(result.file + '.prompt.txt', 'utf8'), prompt);
});

test('non-text assets retain ordinary H3 generation without a literal gate', async () => {
  const text = W.buildDispatchText({ kind: 'character', name: '同学甲', requirement: '浅黄短袖衬衫，中分，人物板无文字。' }, { ...options, kind: 'character' });
  let calls = 0;
  await H.h3Render({ text, outFile: 'workspace/ic_out/person.png', kind: 'character' }, {
    cfg: {}, chat: async () => ({ content: 'A character sheet of a man in a yellow shirt. No text.' }),
    generateTask: async () => { calls++; return { outputs: [{ filename: 'person.png' }] }; },
    downloadTaskOutput: async () => Buffer.from('mock'),
  });
  assert.equal(calls, 1);
});
