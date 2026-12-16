// 12-16 第5章第13镜：站位表江澈画右、唐知夏画左，提示词第一个机位写唐知夏坐画右，接上一镜 22 帧后唐知夏坐进了江澈的椅子
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sideMismatches } from '../lib/core/scene-mv.js';

const facings = [{ role: '江澈', whereEn: 'on the right of the frame' }, { role: '唐知夏', whereEn: 'on the left of the frame' }, { role: '赵景程', whereEn: 'in the middle of the frame' }];
const names = { 江澈: ['Jiang Che'], 唐知夏: ['Tang Zhixia'], 赵景程: ['Zhao Jingcheng'] };

test('第一个机位把人写到站位表的另一边：报出来', () => {
  const t = '[Shot 1] 0-5s: Zhao Jingcheng sits at frame centre. Tang Zhixia sits at the screen-right side of the frame in her white T-shirt. Jiang Che is off screen beyond the left.\n[Shot 2] Jiang Che sits on screen-left.';
  const r = sideMismatches(t, facings, names);
  assert.equal(r.length, 1); assert.match(r[0], /^唐知夏/);
});
test('视线、朝向、画外、所有格、别人做主语、[Shot 2] 以后都不算', () => {
  const t = '[Shot 1] Jiang Che looks toward screen-left at Zhao. Tang Zhixia faces Jiang off the screen-right edge. Tang Zhixia\'s bag on screen-right. Jiang Che, beside him the waitress on screen-left. Tang Zhixia on screen-left.\n[Shot 2] Tang Zhixia sits on screen-right.';
  assert.deepEqual(sideMismatches(t, facings, names), []);
});
