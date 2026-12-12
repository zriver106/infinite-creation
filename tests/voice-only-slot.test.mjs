import test from 'node:test';
import assert from 'node:assert/strict';
import { isVoiceOnlySlot } from '../lib/core/asset-gaps.js';

const base = { category: 'character', name: '换锁师傅', parent_id: '', voice_ref: 'assets/voice/x.flac', image_path: '', description: '只建人物槽（挂音色、供绑定），不出人物板；出片按文字描述' };

test('挂了音色、写明不出人物板的独立人物槽免图', () => {
  assert.equal(isVoiceOnlySlot(base), true);
});
test('没挂音色、有图、变体、没写不出图的都不免', () => {
  assert.equal(isVoiceOnlySlot({ ...base, voice_ref: '' }), false);
  assert.equal(isVoiceOnlySlot({ ...base, image_path: 'assets/a.png' }), false);
  assert.equal(isVoiceOnlySlot({ ...base, name: '换锁师傅·工装' }), false);
  assert.equal(isVoiceOnlySlot({ ...base, parent_id: 'p1' }), false);
  assert.equal(isVoiceOnlySlot({ ...base, description: '中年男锁匠' }), false);
  assert.equal(isVoiceOnlySlot({ ...base, category: 'scene' }), false);
});
