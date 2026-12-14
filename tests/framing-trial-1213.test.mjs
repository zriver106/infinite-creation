// 总导 12-13：一镜一机位两种改法 A（机位一变就拆镜）/ B（一镜一机位、换景别靠运镜）写成规则挂开关验证
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-framing-'));
process.env.IC_DATA_DIR = TMP;
const core = await import('../lib/core/index.js');
const F = await import('../lib/core/framing-trial.js');

const SUB = '0-4s：直接切。江澈说前半句。｜中近景，仪表台上斜朝驾驶座，平视，画里一人，固定｜江澈：我农村出来的。\n'
  + '4-8s：同一镜头继续。江澈说后半句。｜中近景，仪表台上斜朝驾驶座，平视，画里一人，固定｜江澈：总觉得少点什么。\n'
  + '8-14s：直接切。小孟说。｜中近景，仪表台上斜朝副驾座，平视，画里一人，固定｜小孟：那我带您去龙津小区。';

test('机位变化点：同机位的两刻不算，换机位那刻算', () => {
  assert.equal(F.firstCameraChange({ sub_shots: SUB }), 8);
  assert.equal(F.firstCameraChange({ sub_shots: SUB.split('\n').slice(0, 2).join('\n') }), null);
});

test('开关：试验名单只管名单里的镜；A 按机位拆到每镜一个机位', () => {
  const p = core.Projects.create({ name: 'framing', auto_script: false });
  const s = core.Shots.create(p.id, { chapter: '第13章', idx: 15, sub_shots: SUB, duration: 14, visual: 'x', dialogue: '江澈：我农村出来的。\n江澈：总觉得少点什么。\n小孟：那我带您去龙津小区。' });
  const other = core.Shots.create(p.id, { chapter: '第13章', idx: 16, sub_shots: SUB, duration: 14, visual: 'y' });
  F.setTrial(p.id, [s.id], 'B');
  assert.equal(F.framingModeOf(p.id, s.id, {}), 'B');
  assert.equal(F.framingModeOf(p.id, other.id, {}), '');
  assert.equal(F.framingModeOf(p.id, other.id, { framing: { mode: 'A' } }), 'A');
  const ids = F.splitAtCameraChanges(p.id, s.id);
  assert.equal(ids.length, 2);
  const [a, b] = ids.map((id) => core.Shots.get(id));
  assert.equal(F.firstCameraChange(a), null); assert.equal(F.firstCameraChange(b), null);
  assert.equal(a.duration + b.duration, 14);
  assert.equal(core.Shots.get(s.id).status, 'obsolete', '原镜作废（可恢复）');
});

test('runFramingTrial：B 先重写分镜再写提示词再出片；A 拆完直接写提示词', async () => {
  const p = core.Projects.create({ name: 'framing-run', auto_script: false });
  const s = core.Shots.create(p.id, { chapter: '第7章', idx: 12, sub_shots: SUB, duration: 14, visual: 'x' });
  const calls = [];
  const deps = { await: true, waitJob: async (id) => ({ id, status: 'done' }),
    submitWrite: async (a) => { calls.push(a.target === 'visual' ? 'visual' : 'prompt'); return { job: { id: 'j' + calls.length } }; },
    startRender: async (a) => { calls.push('render:' + a.shotId.slice(0, 4)); return { id: 'r' }; } };
  await F.runFramingTrial(p.id, { mode: 'B', shotIds: [s.id], deps });
  assert.deepEqual(calls.slice(0, 2), ['visual', 'prompt']); assert.equal(calls.length, 3);
  const s2 = core.Shots.create(p.id, { chapter: '第7章', idx: 13, sub_shots: SUB, duration: 14, visual: 'x' });
  calls.length = 0;
  const r = await F.runFramingTrial(p.id, { mode: 'A', shotIds: [s2.id], deps });
  assert.equal(r.chapters[0].shots.length, 2);
  assert.deepEqual(calls[0], 'prompt'); assert.equal(calls.filter((c) => c.startsWith('render')).length, 2);
  for (const id of r.chapters[0].shots) assert.equal(F.framingModeOf(p.id, id, {}), 'A');
});

test('规则 A 拆点两边都不短于 3 秒；拆完还有机位变化的按 B 写（总导 12-13）', async () => {
  const F = await import('../lib/core/framing-trial.js');
  const sub = ['0-2s：他坐着｜中景，正面，固定', '2-6s：视线切。他看手机｜特写，手机，固定', '6-8s：他抬头｜中景，正面，固定'].join('\n');
  assert.deepEqual(F.cameraChanges({ sub_shots: sub }), [2, 6]);
  assert.equal(F.splitPointOf({ sub_shots: sub }), null);
  const sub2 = ['0-4s：他坐着｜中景，正面，固定', '4-8s：视线切。他看手机｜特写，手机，固定'].join('\n');
  assert.equal(F.splitPointOf({ sub_shots: sub2 }), 4);
  assert.equal(F.modeAfterSplit({ sub_shots: sub }), 'B');
  assert.equal(F.modeAfterSplit({ sub_shots: '0-4s：他坐着｜中景，正面，固定\n4-6s：他起身｜中景，正面，缓推' }), 'A');
});

test('拆镜后一半是切过去的（视线切或换机位）不拿上一镜尾帧当首帧（12-13 30-17）', async () => {
  const S = await import('../lib/core/shot-split.js');
  assert.equal(S.isCutBetween({ camera: '中景，正面，固定' }, { visual: '视线切。指南摊在膝头', camera: '特写，膝头，固定' }), true);
  assert.equal(S.isCutBetween({ camera: '中景，正面，固定' }, { visual: '他接着说', camera: '特写，膝头，固定' }), true);
  assert.equal(S.isCutBetween({ camera: '中景，正面，固定' }, { visual: '他接着说', camera: '中景，正面，缓推' }), false);
});

test('「同上」是同一机位，不算换机位（12-13 1-15）', async () => {
  const F = await import('../lib/core/framing-trial.js');
  const sub = ['0-3s：他喊｜近景，同上，固定', '3-6s：直接切。主管走开｜中景，工位旁，朝东南，固定', '6-8s：同一镜头。主管进门｜中景，同上，固定', '8-12s：直接切。他冷笑｜近景，工位前方，朝南，固定', '12-14s：直接切。他看手机｜中近景，朝南，固定'].join('\n');
  assert.deepEqual(F.cameraChanges({ sub_shots: sub }), [3, 8, 12]);
  assert.equal(F.splitPointOf({ sub_shots: sub }), 3);
});
