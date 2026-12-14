import test from 'node:test';
import assert from 'node:assert/strict';
import { textInsertSegments, isInsertShot, isConvertPending, classifyInsert, planConvertInserts } from '../lib/core/insert-convert.js';
import { convertVisualError } from '../lib/agent/prompt-write-mcp.js';

const sh = (idx, visual, mode = '') => ({ id: 's' + idx, idx, status: 'active', mode, visual });

test('带字的插入段：中段、没紧跟冒号的都认（12-14 漏的 5 镜）', () => {
  for (const v of ['插入交车单特写：盖章的「全款已结清」一行；切赵景程近景', '二，递上报价单；插入报价单特写。', '澈掏出手机算账，插入计算器结果；嘴角一提', '出手机付款记录。插入手机付款记录页（手机UI母版）：支付成功']) {
    assert.ok(isInsertShot(sh(1, v)), v); assert.ok(isConvertPending(sh(1, v)), v);
  }
});

test('人身上的细节、不带字的物件特写不算', () => {
  for (const v of ['怀里的花，嗤笑。插入特写：江澈抱花的手指一紧，包装纸被攥得起了褶。', '浅色石材地面上。插入特写：地面上一颗后槽牙，不特写血腥。', '手上小汤锅举高。插入特写：锅边热气，两只小青龙红彤彤。']) {
    assert.equal(isInsertShot(sh(1, v)), false, v); assert.deepEqual(textInsertSegments(v), []);
  }
});

test('老口径照旧：「插入：」开头、ui_insert', () => {
  assert.ok(isInsertShot(sh(1, '插入：手机屏幕亮着')));
  assert.ok(isInsertShot(sh(1, '任意', 'ui_insert')));
  assert.equal(isConvertPending(sh(1, '任意', 'ui_insert')), false);
});

test('单据归纸面类', () => {
  assert.equal(classifyInsert('插入报价单特写'), 'paper');
  assert.equal(classifyInsert('插入交车单特写：盖章的「全款已结清」一行'), 'paper');
});

test('按章点名转：中段插入的镜也进计划', () => {
  const p = planConvertInserts([sh(13, '江澈站着'), sh(14, '插入交车单特写：「全款已结清」')]);
  assert.deepEqual(p.convert.map((x) => x.shot.idx), [14]);
});

test('改写后的画面还留着插入段就退回（S-030）', () => {
  assert.match(convertVisualError('赵景程近景；插入交车单特写。', ['赵景程']), /整屏插入/);
  assert.equal(convertVisualError('赵景程站在车门边，手里拿着交车单，单子带角度，他低头念了一句。', ['赵景程']), '');
});
