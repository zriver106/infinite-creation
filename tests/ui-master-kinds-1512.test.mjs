// 跟进2 12-12 第15章：合成母版不看 App 类型套通用模板——自己发出的消息、提醒事项、导航地图；空格处断行、时刻不拆
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

test('kindOf：自己发出的气泡、提醒事项、导航（横屏）各走各的版式', async () => {
  const F = await import('../lib/core/ui-master-fit.js');
  const k = (visual, must) => F.kindOf({ visual, character_ids: '[]', costume_ids: '[]', prop_ids: '[]' }, [], must);
  assert.equal(k('插入：「房子已经签了，不必再谈。」。顾闻山手机上的聊天App对话界面：他刚发出的这条消息是右侧的一个气泡。', '房子已经签了，不必再谈。'), 'chat_me');
  assert.equal(k('插入：「在吗」。手机聊天对话界面，对方发来一条新消息气泡。', '在吗'), 'chat');
  assert.equal(k('插入：「周三 10:00 过户」。江澈手里的手机提醒事项App界面：时间和事项在同一行，旁边一个闹钟小图标。', '周三 10:00 过户'), 'reminder');
  assert.equal(k('插入：「18:26」。手机支架上江澈的手机，横屏是导航App界面：地图上一条路线，前方路段标成堵车的红色。', '18:26'), 'map_land');
  assert.equal(k('插入：步行 1公里。手机屏幕特写，地图上步行一公里。', '步行 1公里'), 'map');
});

test('断行：空格是词界；时刻冒号两边不切', () => {
  const py = 'import sys,json; sys.path.insert(0, "tools"); from textbreak_zh import check_breaks; print(json.dumps([check_breaks(["到账 ","1,000,000.00元"]), check_breaks(["周三 10:","00 过户"])]))';
  const [a, b] = JSON.parse(execFileSync(process.env.IC_RIG_PYTHON || 'python', ['-X', 'utf8', '-c', py], { encoding: 'utf8' }));
  assert.deepEqual(a, []);
  assert.equal(b.length, 1);
});

test('compose_ui 新版式都能出图', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uik-'));
  for (const [kind, txt] of [['chat_me', '房子已经签了，不必再谈。'], ['reminder', '周三 10:00 过户'], ['map', '步行 1公里'], ['map_land', '18:26']]) {
    const out = path.join(dir, kind + '.png');
    execFileSync(process.env.IC_RIG_PYTHON || 'python', ['-X', 'utf8', 'tools/ui_master/compose_ui.py', kind, out, txt], { stdio: 'ignore' });
    assert.ok(fs.existsSync(out), kind);
    const rows = JSON.parse(fs.readFileSync(out + '.rows.json', 'utf8'));
    if (kind === 'reminder') assert.deepEqual(rows[0].rows, ['周三 10:00 过户'], '提醒一行写完');
  }
});

test('折行：叠字不拆、动作动词前可断（12-12 29-18「回家｜拿爷爷的书」）', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync('python', ['-X', 'utf8', '-c', "import sys;sys.path.insert(0,'tools');import textbreak_zh as t;L=t.break_lines('校庆完回家拿爷爷的书',lambda x:len(x)<=6);print('|'.join(L));print(len(t.check_breaks(L)));print(t.bad_cut(list('拿爷爷'),1))"], { encoding: 'utf8' }).trim().split(/\r?\n/);
  const assert = (await import('node:assert/strict')).default;
  assert.equal(out[0], '校庆完回家|拿爷爷的书'); assert.equal(out[1], '0'); assert.equal(out[2], 'True');
});
