// 总导 12-13：24-12、15、16 江澈带泥膜换了脸，验收拿状态图上的泥脸认人、判了同一人。
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { faceAlteringCostume, qaPrompt } = await import('../lib/agent/clip-qa.js');
test('泥膜、浓妆、面具类状态图认作改脸；普通衣服、灰褐色衣服不算', () => {
  assert.equal(faceAlteringCostume({ name: '江澈·洗筋排灰褐污垢', description: '状态设定板…' }), true);
  assert.equal(faceAlteringCostume({ name: '某人·舞台浓妆', description: '' }), true);
  assert.equal(faceAlteringCostume({ name: '韩子骁·灰褐夹克', description: '服装设定板' }), false);
  assert.equal(faceAlteringCostume({ name: '工人·水泥工装', description: '' }), false);
});
test('认人提示：服装图的脸不作依据；改脸状态比骨相、不因遮挡放过', () => {
  const p = qaPrompt({ frameTimes: [0.3, 2.3, 4.3], faceImages: 1, faceNames: ['江澈'], faceAltered: ['江澈·洗筋排灰褐污垢'], costumes: ['x'], costumeImages: 1 });
  assert.match(p, /不拿它上面的脸认人/);
  assert.match(p, /比骨相/);
});
