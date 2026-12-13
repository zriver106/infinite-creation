// 总导 12-12：场景车道只有一条 H3 线，出图 10–20 秒、审图几分钟，6 张 _MV 排着、8189 大半时间空着。每车道多开几条（出图仍一张张排）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('h3Threads：每车道按配置开多条，第一条名字照旧，可关', async () => {
  const H = await import('../lib/core/h3-thread.js');
  const names = H.h3Threads({ assetImage: {} }).map((t) => t.name);
  assert.deepEqual(names, ['H3·人物', 'H3·人物2', 'H3·场景', 'H3·场景2', 'H3·场景3', 'H3·道具UI', 'H3·道具UI2']);
  assert.deepEqual(H.h3Threads({ assetImage: { h3Lanes: { person: 1, scene: 1, prop: 1 } } }).map((t) => t.session), ['h3:person', 'h3:scene', 'h3:prop']);
  assert.ok(H.h3Threads({ assetImage: {} }).every((t) => H.isH3Thread(t)));
  assert.deepEqual(H.h3Threads({ assetImage: { h3: false } }), []);
});
