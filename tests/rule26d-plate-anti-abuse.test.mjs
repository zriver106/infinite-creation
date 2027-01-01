import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate DB/data dir before importing core modules
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-rule26d-'));
process.env.IC_DATA_DIR = tmpDir;
process.env.DATA_DIR = tmpDir;

const core = await import('../lib/core/index.js');
const CP = await import('../lib/core/camera-plate.js');
const { stalePlateWarningOf, compactPromptBrief, PROMPT_BRIEF_MAX_BYTES } = await import('../lib/agent/prompt-write-mcp.js');

const CAM = 'FIXED，平视中景';
const BG = '左后寸头男穿淡黄Polo衫，右后齐肩黑发女穿驼色开衫。';

async function setupWithCast() {
  const p = core.Projects.create({ name: 'R26D_' + Math.random().toString(36).slice(2, 7) });
  const ch = core.Chapters.list(p.id)[0].title;
  const dir = core.projectDir(p.id);
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'src.png'), 'img');
  const mkChar = (name) => core.Assets.create(p.id, { category: 'character', name, description: name });
  const cJiang = mkChar('江澈');
  const cHan = mkChar('韩志成');
  const cZhao = mkChar('赵景程');
  const cTang = mkChar('唐知夏');
  const mk = (idx, extra = {}) => core.Shots.create(p.id, {
    chapter: ch,
    idx,
    scene_name: '办公室',
    camera: CAM,
    visual: '画面',
    duration: 5,
    status: 'pending',
    ...extra,
  });
  const s1 = mk(1, { character_ids: [cJiang.id, cHan.id] });
  mk(2, { character_ids: [cJiang.id] });
  const s3 = mk(3, { character_ids: [cZhao.id, cTang.id] });
  mk(4, { character_ids: [cJiang.id] });
  const s5 = mk(5, { character_ids: [cJiang.id, cHan.id] });
  const plate = await CP.createPlate(
    p.id,
    { name: '工位正拍', camera: CAM, background: BG, source: { path: 'assets/src.png', shot_id: s1.id } },
    { ffmpeg: async (a) => fs.writeFileSync(a[a.length - 1], 'img') },
  );
  CP.approvePlate(p.id, plate.id, plate.source.rel, '审图员');
  return { p, ch, s1, s3, s5, plate };
}

test('Rule 26D: isPlatePath & stalePlateWarningOf flag stale camera-plates on rewrite only', () => {
  assert.equal(CP.isPlatePath('frames/plates/plate-12e5890b/source.png'), true);
  assert.equal(CP.isPlatePath('frames\\plates\\plate-12e5890b\\cand_1.png'), true);
  assert.equal(CP.isPlatePath('frames/prev_shot/s1.png'), false);

  const shot = { first_frame_path: 'frames/plates/plate-12e5890b/source.png' };
  const warn = stalePlateWarningOf(shot, { isRewrite: true });
  assert.match(warn, /Rule 26D/);
  assert.match(warn, /plate-12e5890b/);
  assert.equal(stalePlateWarningOf(shot, { isRewrite: false }), '');
  assert.equal(stalePlateWarningOf({ first_frame_path: 'frames/other/a.png' }, { isRewrite: true }), '');
});

test('Rule 26D: compactPromptBrief preserves stale_plate_warning under >60KB input', () => {
  const w = stalePlateWarningOf({ first_frame_path: 'frames/plates/plate-3260f717/source.png' }, { isRewrite: true });
  const out = compactPromptBrief({
    chapter: '第1章',
    shot_id: 's1',
    idx: 1,
    stale_plate_warning: w,
    chapter_novel: '原著'.repeat(12000),
    chapter_script: '剧本'.repeat(10000),
    previous_prompt: 'P'.repeat(9000),
  }, { maxBytes: PROMPT_BRIEF_MAX_BYTES });
  assert.ok(Buffer.byteLength(JSON.stringify(out), 'utf8') <= PROMPT_BRIEF_MAX_BYTES);
  assert.equal(out.stale_plate_warning, w);
});

test('Rule 26D: applyPlate guards mismatched cast and rewrite shots; force overrides', async () => {
  const { p, s1, s3, s5, plate } = await setupWithCast();
  // Source shot s1 matches anchor cast; mismatched s3 blocked; matching non-adjacent s5 allowed
  const r1 = CP.applyPlate(p.id, plate.id, [s1.id, s3.id, s5.id]);
  assert.deepEqual(r1.applied.map((x) => x.shot_id).sort(), [s1.id, s5.id].sort());
  assert.equal(r1.skipped.length, 1);
  assert.equal(r1.skipped[0].shot_id, s3.id);
  assert.match(r1.skipped[0].why, /绑定人物集合.*不一致/);

  // Explicit rewrite guard blocks s5 unless force:true
  const r2 = CP.applyPlate(p.id, plate.id, [s5.id], { isRewrite: true });
  assert.equal(r2.applied.length, 0);
  assert.match(r2.skipped[0].why, /返修重撰镜默认禁止/);

  // Explicit force:true overrides both guards
  const r3 = CP.applyPlate(p.id, plate.id, [s3.id], { isRewrite: true, force: true });
  assert.equal(r3.applied.length, 1);
  assert.equal(r3.applied[0].shot_id, s3.id);
});

test('Rule 26D: rulebooks advise against camera-plate abuse', () => {
  const root = process.cwd();
  const h3 = fs.readFileSync(path.join(root, 'skills', 'h3-prompt-writing', '规则全文.md'), 'utf8');
  const ad = fs.readFileSync(path.join(root, 'skills', 'adapt-rules', '规则全文.md'), 'utf8');
  assert.match(h3, /Rule 26D/);
  assert.match(h3, /默认不靠静态 `camera-plate` 首帧锁场景/);
  assert.match(ad, /默认不滥用静态 `camera-plate`/);
});
