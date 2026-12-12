import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYlow, whiteRuns, runFrameQa } from '../lib/core/frame-qa.js';

const meta = (pairs) => pairs.map(([t, y], i) => 'frame:' + i + ' pts:' + i + ' pts_time:' + t + '\nlavfi.signalstats.YLOW=' + y).join('\n');

test('连续白帧 ≥1.5 秒拦，短的只提醒，白底卡（YLOW 低）不算', async () => {
  const s = [[0, 20], [0.5, 226], [1, 226], [1.5, 226], [2, 226], [2.5, 25], [3, 230], [3.5, 30], [4, 44]];
  assert.deepEqual(whiteRuns(parseYlow(meta(s))), [{ start: 0.5, end: 2.5, sec: 2 }, { start: 3, end: 3.5, sec: 0.5 }]);
  const r = await runFrameQa('x.mp4', { capture: async () => meta(s) });
  assert.equal(r.block, true); assert.match(r.reasons[0], /白屏 1 处：0:00（2 秒）/); assert.equal(r.warn.length, 1);
  const ok = await runFrameQa('x.mp4', { capture: async () => meta([[0, 28], [0.5, 44], [1, 44]]) });
  assert.equal(ok.block, false);
});
