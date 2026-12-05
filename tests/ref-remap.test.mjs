// 旧提示词 + 出片时补送的场景多视角图：编号按实发顺移、补定义句（12-04 V3 第16章镜3：REF_3 音色变成了机位场景图）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remapForInsertedMvRefs } from '../lib/agent/blocking-precheck.js';

const t = 'subject_definitions:\n__MINIMAX_H3_REF_1__ is Jiang Che.\n__MINIMAX_H3_REF_2__ is He Qihang.\n__MINIMAX_H3_REF_3__ is He Qihang\'s voice (S1).\n\nJiang (__MINIMAX_H3_REF_1__) talks; voice __MINIMAX_H3_REF_3__.';

test('机位场景图插在人物和音色之间：音色顺移到 REF_4，补 REF_3 场景图定义，定义按编号排', () => {
  const r = remapForInsertedMvRefs(t, [{ type: 'image' }, { type: 'image' }, { type: 'image', sceneMv: 'shot' }, { type: 'audio' }]);
  assert.equal(r.fixed, true);
  assert.match(r.text, /__MINIMAX_H3_REF_4__ is He Qihang's voice/);
  assert.match(r.text, /__MINIMAX_H3_REF_3__ is the empty view of this location/);
  assert.match(r.text, /voice __MINIMAX_H3_REF_4__\.$/);
  const defs = r.text.split('\n').filter((l) => /^__MINIMAX_H3_REF_\d+__ is/.test(l)).map((l) => Number(/REF_(\d+)/.exec(l)[1]));
  assert.deepEqual(defs, [1, 2, 3, 4]);
  // 再跑一次不再动（编号已对上）
  assert.equal(remapForInsertedMvRefs(r.text, [{}, {}, { sceneMv: 'shot' }, {}]).fixed, false);
});

test('编号数对不上（不是单纯补了场景图）就不动，交给重写', () => {
  assert.equal(remapForInsertedMvRefs(t, [{}, {}, {}, { sceneMv: 'shot' }, {}]).fixed, false);
  assert.equal(remapForInsertedMvRefs(t, [{}, {}, {}]).fixed, false);
});
