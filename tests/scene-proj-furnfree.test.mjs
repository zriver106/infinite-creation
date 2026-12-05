// 家具区只给位置（12-05 站位）：起图家具区填平糊开、遮罩里满降噪重画、家具参考图当 Picture 2
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-furnfree-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');

test('blank：遮罩区填平（方块轮廓没了），输出羽化遮罩', () => {
  const W = 320; const H = 180;
  const ppm = (f, buf, ch) => fs.writeFileSync(f, Buffer.concat([Buffer.from((ch === 1 ? 'P5' : 'P6') + '\n' + W + ' ' + H + '\n255\n'), buf]));
  const img = Buffer.alloc(W * H * 3, 200); const m = Buffer.alloc(W * H, 0);
  for (let y = 90; y < 170; y++) for (let x = 100; x < 220; x++) { m[y * W + x] = 255; if (x > 140 && x < 180 && y > 110 && y < 150) { const i = (y * W + x) * 3; img[i] = img[i + 1] = img[i + 2] = 30; } }
  const I = path.join(tmp, 'i.ppm'); const Mk = path.join(tmp, 'm.pgm'); ppm(I, img, 3); ppm(Mk, m, 1);
  const job = path.join(tmp, 'b.json'); const cond = path.join(tmp, 'c.png'); const fm = path.join(tmp, 'f.png');
  fs.writeFileSync(job, JSON.stringify({ blank: { init: I, mask: Mk, out_cond: cond, out_mask: fm, dilate: 4, feather: 3 } }));
  const r = JSON.parse(execFileSync('python', ['-X', 'utf8', path.join(process.cwd(), 'tools', 'scene_render', 'proj_shell.py'), job]).toString().trim());
  assert.equal(r.ok, true); assert.ok(fs.existsSync(cond) && fs.existsSync(fm));
  const px = JSON.parse(execFileSync('python', ['-c', 'import cv2,sys,json;a=cv2.imread(sys.argv[1]);m=cv2.imread(sys.argv[2],0);print(json.dumps([int(a[130,160].mean()),int(m[130,160]),int(m[10,10])]))', cond, fm]).toString());
  assert.ok(px[0] > 120, '暗方块被填平：' + px[0]);
  assert.ok(px[1] > 200 && px[2] < 20, '遮罩：家具区白、壳黑');
});

test('h3Edit：给 mask 就只在遮罩里重画（SetLatentNoiseMask），extra 进 images.image_2', async () => {
  const { h3Edit } = await import('../lib/agent/scene-mv.js');
  const f = (n) => { const p = path.join(tmp, n); fs.writeFileSync(p, Buffer.alloc(100, 1)); return p; };
  let wf = null;
  await h3Edit({}, f('in.png'), path.join(tmp, 'out.png'), 'x', { denoise: 1.0, mask: f('mk.png'), extra: [f('ref.png')], deps: {
    uploadTaskInput: async (_c, _p, name) => name, generateTask: async (_c, w) => { wf = w; return { outputs: [{ filename: 'a.png' }] }; }, downloadTaskOutput: async () => Buffer.alloc(10) } });
  assert.equal(wf['93'].class_type, 'SetLatentNoiseMask');
  assert.deepEqual(wf['38'].inputs.latent_image, ['93', 0]);
  assert.equal(wf['38'].inputs.denoise, 1.0);
  assert.ok(Array.isArray(wf['32'].inputs['images.image_2']));
});

test('furnFreePrompt：写规格和排×列，有参考图才提 Picture 2', async () => {
  const { furnFreePrompt } = await import('../lib/agent/scene-proj.js');
  const M = { workstations: { rows: [1, 2], cols: [1, 2, 3], detail: '浅灰布面隔板' } };
  const a = furnFreePrompt(M, { hasRef: true }); const b = furnFreePrompt(M, {});
  assert.ok(/2 rows x 3 columns/.test(a) && /浅灰布面隔板/.test(a) && /Picture 2/.test(a));
  assert.ok(!/Picture 2/.test(b));
});

test('furnitureSpec：没写 spec 的家具也列出品类（去方位、去括号、合并同名计数）', async () => {
  const SP = await import('../lib/agent/scene-proj.js');
  const t = SP.furnitureSpec({ items: [{ name: '南北向长玻璃柜台' }, { name: '客人椅·南' }, { name: '客人椅·北' }, { name: '电子秤（屏朝西）' }, { name: '门' }] });
  assert.match(t, /家具品类只有这些.*南北向长玻璃柜台、客人椅 ×2、电子秤/);
  assert.doesNotMatch(t, /、门/);
  assert.match(SP.projReviewPrompt({ items: [] }), /剪影描边/);
});
