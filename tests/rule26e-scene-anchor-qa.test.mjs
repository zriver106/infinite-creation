import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-rule26e-'));
process.env.IC_DATA_DIR = tmpDir;
process.env.DATA_DIR = tmpDir;

const core = await import('../lib/core/index.js');
const QA = await import('../lib/agent/clip-qa.js');
const CP = await import('../lib/core/camera-plate.js');

const CAM = 'FIXED，平视中景';
const BG = '左后寸头男穿淡黄Polo衫，右后齐肩黑发女穿驼色开衫。';

test('Rule 26E-1: anchorSameLocationShot returns earliest valid same-scene shot & reviewClip sends [anchor#1, prev#2]', async () => {
  const p = core.Projects.create({ name: 'R26E_' + Math.random().toString(36).slice(2, 7) });
  const ch = core.Chapters.list(p.id)[0].title;
  const dir = core.projectDir(p.id);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  const sceneRoot = core.Assets.create(p.id, { category: 'scene', name: '餐厅', description: '餐厅' });
  const sceneChild = { id: 'sc_child_virtual', category: 'scene', name: '餐厅·午后', parent_id: sceneRoot.id, description: '午后' };
  for (const name of ['s1.mp4', 's2.mp4', 's3.mp4']) fs.writeFileSync(path.join(dir, 'shots', name), 'vid');

  const s1 = core.Shots.create(p.id, { chapter: ch, idx: 1, scene_ids: [sceneRoot.id], scene_name: '餐厅', visual: '开场', duration: 4, status: 'done', video_path: 'shots/s1.mp4' });
  const s2 = { ...core.Shots.create(p.id, { chapter: ch, idx: 2, scene_ids: [sceneRoot.id], scene_name: '餐厅·午后', visual: '镜像错镜', duration: 4, status: 'done', video_path: 'shots/s2.mp4' }), scene_ids: [sceneChild.id] };
  const s3 = { ...core.Shots.create(p.id, { chapter: ch, idx: 3, scene_ids: [sceneRoot.id], scene_name: '餐厅·午后', visual: '继续', duration: 4, status: 'done', video_path: 'shots/s3.mp4' }), scene_ids: [sceneChild.id] };

  const list = [s1, s2, s3];
  const getA = (id) => (id === sceneRoot.id ? sceneRoot : id === sceneChild.id ? sceneChild : null);
  assert.equal(QA.anchorSameLocationShot(s3, list, getA).id, s1.id);
  assert.equal(QA.prevSameLocationShot(s3, list, getA).id, s2.id);

  let sentMsgs = null;
  const out = await QA.qaClip(
    { projectId: p.id, cfg: { generation: { clipQaCache: false, clipQaCrowdVotes: 1 } } },
    s3,
    'shots/s3.mp4',
    'cand3',
    [],
    {
      noCache: true,
      listShots: () => list,
      getAsset: getA,
      selectedForShot: () => null,
      probe: async () => ({ duration: 4, width: 640, height: 360 }),
      extract: async (_abs, outFile) => { fs.writeFileSync(outFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); },
      chat: async (_cfg, msgs) => {
        sentMsgs = msgs;
        return {
          content: JSON.stringify({
            verdict: 'fail',
            items: [
              { key: 'blocking', ok: true, note: '' },
              { key: 'landmarks', ok: true, note: '' },
              { key: 'crowd', ok: true, note: '' },
              { key: 'duplicates', ok: true, note: '' },
              { key: 'cutback', ok: false, note: '相对第1镜锚点落地窗左右镜像翻转' },
              { key: 'skin', ok: true, note: '' },
              { key: 'hazard', ok: true, note: '' },
              { key: 'panel', ok: true, note: '' },
            ],
          }),
        };
      },
    },
  );
  assert.equal(out.cutback_anchor_idx, 1);
  assert.equal(out.cutback_idx, 2);
  // Check prompt mentions both anchor #1 and prev #2 plus 2-frame instruction
  const userContent = sentMsgs[1].content;
  const txtPart = userContent.find((c) => c.type === 'text').text;
  const imgParts = userContent.filter((c) => c.type === 'image_url');
  assert.match(txtPart, /最后 2 张是本章同一地点的双对照中帧/);
  assert.match(txtPart, /第1镜中帧/);
  assert.match(txtPart, /第2镜中帧/);
  assert.ok(imgParts.length >= 2, 'must send both anchor and prev reference frames');
});

test('Rule 26E-1: cutback is in AUTO_NOTE_KEYS and checks mirror/tabletop/pop-in', () => {
  assert.ok(QA.AUTO_NOTE_KEYS.includes('cutback'));
  const p = QA.qaPrompt({
    keys: ['cutback'],
    cutback: '倒数第 2 张是本场首镜锚点第1镜中帧，最后 1 张是最近同地点前镜第2镜中帧',
    cutbackCount: 2,
    characterCount: 2,
  });
  assert.match(p, /左右镜像翻转/);
  assert.match(p, /盘子、碗筷、杯具/);
  assert.match(p, /凭空刷出或消失/);
  assert.match(p, /Rule 26E/);
});

test('Rule 26E-2: applyPlate blocks cross-chapter static plate reuse unless force:true', async () => {
  const p = core.Projects.create({ name: 'R26E_PLATE_' + Math.random().toString(36).slice(2, 7) });
  const ch1 = core.Chapters.list(p.id)[0].title;
  const ch2 = core.Chapters.create(p.id, { title: '第2章' }).title;
  const dir = core.projectDir(p.id);
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'src.png'), 'img');
  const s1 = core.Shots.create(p.id, { chapter: ch1, idx: 1, scene_name: '办公室', camera: CAM, visual: '画面', duration: 5, status: 'pending' });
  const s2 = core.Shots.create(p.id, { chapter: ch2, idx: 1, scene_name: '办公室', camera: CAM, visual: '画面', duration: 5, status: 'pending' });
  const plate = await CP.createPlate(
    p.id,
    { name: '跨集测试底图', camera: CAM, background: BG, source: { path: 'assets/src.png', shot_id: s1.id } },
    { ffmpeg: async (a) => fs.writeFileSync(a[a.length - 1], 'img') },
  );
  CP.approvePlate(p.id, plate.id, plate.source.rel, '审图员');

  const blocked = CP.applyPlate(p.id, plate.id, [s2.id]);
  assert.equal(blocked.applied.length, 0);
  assert.match(blocked.skipped[0].why, /严禁跨集复用静态首帧底图（Rule 26E）/);

  const forced = CP.applyPlate(p.id, plate.id, [s2.id], { force: true });
  assert.equal(forced.applied.length, 1);
});
