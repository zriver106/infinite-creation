import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
writeTempIcConfig(fs.mkdtempSync(path.join(os.tmpdir(), 'ic-body-frame-')));
globalThis.fetch = async () => { throw new Error('No network or GPU in body-frame tests'); };
const { keyframeBodyFrameEvidence } = await import('../lib/agent/keyframe-rig.js');
const { compileKeyframeBrief } = await import('../lib/agent/keyframe-brief.js');
const { personFacing } = await import('../lib/core/scene-mv.js');

const north = { pos: [0, 3], yaw: 180, roll: 0, lens_mm: 35 };
const south = { pos: [0, -3], yaw: 0, roll: 0, lens_mm: 35 };
const people = [{ role: '韩', x: 0, y: 0, yaw: 270, pose: 'stand' }, { role: '江', x: 0, y: 0, yaw: 90, pose: 'sit' }];
const args = { stage: 'scene', which: 'first', sourceContext: '韩身体朝西，江身体朝东。韩本人右手搂许的腰，许本人左手落在韩的手臂；韩看向江。南墙门关闭。', sourcePrompt: '按原位生成真实人物，保持接触。' };
const hand = '韩本人右手搂许的腰，许本人左手落在韩的手臂；韩看向江。';
const response = (extra = {}) => ({ stage: 'scene', which: 'first', moment: '保持镜头初态。', spatial: '南墙门关闭，保留所有世界座位和遮挡。',
  appearance: '韩在近处站着，穿深色上衣；江在其对面坐着，穿白色短袖。', action: hand, props: '餐盘仍在桌面。', visible_text: [], ...extra });

test('world west projects frame right from north, east projects left; reverse camera changes projection only', () => {
  const before = JSON.stringify(people);
  const n = keyframeBodyFrameEvidence(north, people), s = keyframeBodyFrameEvidence(south, people);
  assert.match(n[0].zh, /投影偏画面右/);
  assert.match(n[1].zh, /投影偏画面左/);
  assert.match(s[0].zh, /投影偏画面左/);
  assert.match(s[1].zh, /投影偏画面右/);
  assert.equal(n[0].zh, personFacing(north, people[0]).zh);
  assert.equal(JSON.stringify(people), before, 'never rotate people or swap hands in world data');
  assert.doesNotMatch(JSON.stringify(n), /目光|眼神|看向|右手|左手|270|90/);
});

test('native compiler receives world reasoning evidence but assembles deterministic projected body headings', async () => {
  const compileAt = (cam) => {
    const bodyFrameEvidence = keyframeBodyFrameEvidence(cam, people);
    return compileKeyframeBrief({}, { ...args, bodyFrameEvidence }, { brainChat: async (_cfg, messages) => {
      const input = JSON.parse(messages[1].content);
      assert.equal(input.sourceContext, args.sourceContext, 'world context remains intact for reasoning');
      assert.deepEqual(input.bodyFrameEvidence, bodyFrameEvidence);
      assert.match(messages[0].content, /不可把人物朝西直接输出给图像模型/);
      return { content: JSON.stringify(response()) };
    } });
  };
  const n = await compileAt(north), s = await compileAt(south);
  assert.match(n.prompt, /韩：身体侧面对镜头，身体朝向平面投影偏画面右/);
  assert.match(n.prompt, /江：身体侧面对镜头，身体朝向平面投影偏画面左/);
  assert.match(s.prompt, /韩：身体侧面对镜头，身体朝向平面投影偏画面左/);
  assert.ok(n.prompt.includes(hand)); assert.ok(s.prompt.includes(hand), 'authored gaze and anatomical hands do not reverse');
  assert.ok(n.prompt.includes('南墙门关闭')); assert.ok(s.prompt.includes('南墙门关闭'));
  assert.doesNotMatch(n.prompt, /身体朝西|身体朝东/);
  assert.notEqual(n.source_hash, s.source_hash);
  assert.deepEqual(n.evidence.bodyFrameEvidence, keyframeBodyFrameEvidence(north, people));
});

test('roll and incomplete geometry never invent horizontal body direction', async () => {
  const bodyFrameEvidence = keyframeBodyFrameEvidence({ ...north, roll: 12 }, people);
  assert.ok(bodyFrameEvidence.every((p) => p.placementUnknown));
  assert.ok(bodyFrameEvidence.every((p) => !/投影偏画面[左右]/.test(p.zh)));
  assert.match(bodyFrameEvidence[0].zh, /身体侧面对镜头/);
  const out = await compileKeyframeBrief({}, { ...args, bodyFrameEvidence }, { brainChat: async () => ({ content: JSON.stringify(response()) }) });
  assert.match(out.prompt, /横向投影未确定，不猜左右朝向/);
  assert.doesNotMatch(out.prompt, /投影偏画面[左右]/);
  assert.equal(keyframeBodyFrameEvidence({ ...north, roll: 'unknown' }, people)[0].placementUnknown, true);
  assert.match(keyframeBodyFrameEvidence(north, [{ role: '无朝向', x: 0, y: 0 }])[0].zh, /尚未确定/);
});

test('model cannot repeat body heading in world or frame directions, including observed production wording', async () => {
  const bodyFrameEvidence = keyframeBodyFrameEvidence(north, [...people,
    { role: '韩子骁', x: 0, y: 0, yaw: 270 }, { role: '许曼宁', x: 0, y: 0, yaw: 270 }]);
  for (const action of ['韩身体朝西。', '江面朝东。', 'His body faces west.',
    '身体朝房间西侧。', '许曼宁也朝房间西侧站立。', '韩子骁身体朝向画面左。',
    '韩子骁身体朝向画面右。', '韩子骁面向镜头。', '许曼宁也朝房间西侧站立并看着江。']) {
    await assert.rejects(compileKeyframeBrief({}, { ...args, bodyFrameEvidence }, { brainChat: async () => ({ content: JSON.stringify(response({ action })) }) }), /正文重复声明人物身体朝向/);
  }
});

test('authored gaze, head turns, anatomical hand contact and wall directions remain untouched', async () => {
  const bodyFrameEvidence = keyframeBodyFrameEvidence(north, people);
  for (const action of [hand, '韩的头朝向画面左，眼睛看着江。', '韩朝右看着江，身体保持不动。',
    '韩朝右伸出本人右手，江本人左手扶住韩的手腕。', '韩在画面左侧，江在画面右侧。',
    '南墙门朝房间西侧开启，西墙保持原位。']) {
    const out = await compileKeyframeBrief({}, { ...args, bodyFrameEvidence }, { brainChat: async () => ({ content: JSON.stringify(response({ action })) }) });
    assert.ok(out.prompt.includes(action), 'must preserve authored non-body evidence verbatim');
    assert.match(out.prompt, /韩：身体侧面对镜头，身体朝向平面投影偏画面右/);
  }
});
