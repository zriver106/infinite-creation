import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-rule21-22-'));
writeTempIcConfig(tmpRoot);
const ROOT = process.cwd();
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/')) return next(pathToFileURL(path.join(ROOT, spec.slice(2))).href, ctx);
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const { cameraStareInDialogueRisks } = await import('../lib/core/prompt-lints.js');
const QA = await import('../lib/agent/clip-qa.js');
const RF = await import('../lib/agent/review-fix.js');
const { checkChapterBgmReady } = await import('../lib/core/chapter-music.js');
const core = await import('../lib/core/index.js');
const tools = await import('../lib/agent/tools.js');
const { POST: EXPORT_POST } = await import('../app/api/projects/[id]/export/route.js');

const RULEBOOK = fs.readFileSync(new URL('../skills/h3-prompt-writing/规则全文.md', import.meta.url), 'utf8');

function hasFfmpeg() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

describe('Rule 21A — 规则书去「面朝镜头」毒规', () => {
  test('FX-027 / E-003 / E2-LR 不再要求对人说话面朝镜头，并写入对手锚定写法', () => {
    const fx27 = RULEBOOK.slice(RULEBOOK.indexOf('### 〔FX-027〕'), RULEBOOK.indexOf('### 〔FX-029〕'));
    assert.ok(fx27.length > 100, '找到 FX-027 段');
    assert.doesNotMatch(fx27, /Xia Ning's face is turned toward the camera/);
    assert.doesNotMatch(fx27, /standing in the doorway facing the camera/);
    assert.match(fx27, /严禁.*face is turned toward the camera/);
    assert.match(fx27, /three-quarter profile, eyes locked on/);
    assert.match(fx27, /侧向双人中景/);
    assert.match(fx27, /eyes locked past the frame edge/);
    assert.match(fx27, /独白\/自言自语/);
    assert.match(fx27, /手持\/出示道具/);
    assert.match(fx27, /机位物理偏轴/);
    assert.match(fx27, /35°–55°/);
    assert.doesNotMatch(fx27, /OTS/);

    const e003 = RULEBOOK.slice(RULEBOOK.indexOf('### 〔E-003〕'), RULEBOOK.indexOf('#### 〔E-004〕'));
    assert.doesNotMatch(e003, /facing the camera at least three-quarter/);
    assert.match(e003, /three-quarter toward addressee/);
  });
});

describe('Rule 21B — cameraStareInDialogueRisks 预检', () => {
  test('命中 EP01 #41 等对白镜引向镜头句式', () => {
    const ep1_41 = [
      "Gaze lock: whenever Han Zhicheng speaks, his eyes stay on Jiang Che's face; he never looks into the camera lens.",
      "Han Zhicheng's face is turned toward the camera, about thirty degrees off front, both eyes and his mouth in view.",
      'Han Zhicheng (S1), curt, fast, in his usual voice, says <d>[Chinese] 你再改一下，十二点前交给我！</d>',
    ].join('\n');
    const hits = cameraStareInDialogueRisks(ep1_41, { dialogue: '韩志成：你再改一下，十二点前交给我！' });
    assert.ok(hits.length > 0);
    assert.ok(hits.some((h) => /face is turned toward the camera/i.test(h)));

    assert.ok(cameraStareInDialogueRisks(
      'She turns her face toward the camera and says <d>[Chinese] 别走了。</d>',
      { dialogue: '唐知夏：别走了。' },
    ).length > 0);

    assert.ok(cameraStareInDialogueRisks(
      'He is looking toward the camera. He (S1) says <d>[Chinese] 谁？</d>',
      { dialogue: '江澈：谁？' },
    ).length > 0);

    assert.ok(cameraStareInDialogueRisks(
      'He (S1), facing the camera, says <d>[Chinese] 跟我来。</d>',
      { dialogue: '江澈：跟我来。' },
    ).length > 0);
  });

  test('命中 EP01 #40 / EP02 #01 等带角度插入语 Tier 2 变体且不误伤行内否定', () => {
    assert.ok(cameraStareInDialogueRisks(
      'His face turned about thirty degrees off front toward the camera, both eyes and mouth in view. Han Zhicheng (S1) says <d>[Chinese] 这份方案重写。</d>',
      { dialogue: '韩志成：这份方案重写。' },
    ).length > 0);
    assert.ok(cameraStareInDialogueRisks(
      'Her face three-quarter to the camera, mouth visible. Xu Manning (S1) says <d>[Chinese] 我们分手吧。</d>',
      { dialogue: '许曼宁：我们分手吧。' },
    ).length > 0);
    assert.ok(cameraStareInDialogueRisks(
      'His chin swings sharply toward the camera. He (S1) says <d>[Chinese] 谁说的？</d>',
      { dialogue: '江澈：谁说的？' },
    ).length > 0);
    assert.ok(cameraStareInDialogueRisks(
      'His face is toward the camera, about twenty degrees off front. He (S1) says <d>[Chinese] 信号不好。</d>',
      { dialogue: '江澈：信号不好。' },
    ).length > 0);
    // 行内否定句必须零误伤（包括 Rule 21A 正例句式）
    assert.deepEqual(cameraStareInDialogueRisks(
      'He turns his head and eyes right directly onto seated Jiang Che—never toward the camera lens. Han Zhicheng (S1) says <d>[Chinese] 十二点前交。</d>',
      { dialogue: '韩志成：十二点前交。' },
    ), []);
    assert.deepEqual(cameraStareInDialogueRisks(
      'Her head angled slightly left, not toward the camera. She (S1) says <d>[Chinese] 知道了。</d>',
      { dialogue: '唐知夏：知道了。' },
    ), []);
  });

  test('放行对手锚定同框、画外对手、否定句、Space 机位朝向及纯 OS/旁白/系统', () => {
    const goodInFrame = [
      'Space: Jiang Che sits facing the camera.',
      'Han Zhicheng turns his head and eyes right and slightly down directly onto seated Jiang Che at screen-right in three-quarter profile, eyes locked on Jiang Che—never toward the camera lens.',
      'Han Zhicheng (S1), curt, fast, in his usual voice, says <d>[Chinese] 你再改一下，十二点前交给我！</d>',
    ].join('\n');
    assert.deepEqual(cameraStareInDialogueRisks(goodInFrame, { dialogue: '韩志成：你再改一下，十二点前交给我！' }), []);

    const goodOffscreen = [
      'Three-quarter view aimed toward screen-right, eyes locked past the frame edge on Jiang Che; neither looks into the camera lens.',
      'Han Zhicheng (S1), firm, in his usual voice, says <d>[Chinese] 过来。</d>',
    ].join('\n');
    assert.deepEqual(cameraStareInDialogueRisks(goodOffscreen, { dialogue: '韩志成：过来。' }), []);

    const osOnly = 'He stares straight into the camera lens. An off-screen inner-monologue voice (S1) narrates <d>[Chinese] 不对劲。</d>';
    assert.deepEqual(cameraStareInDialogueRisks(osOnly, { dialogue: '江澈（OS）：不对劲。' }), []);
  });

  test('豁免视频通话/直播/自拍/监控门铃；不误豁免自拍杆道具', () => {
    const bad = 'His face is turned toward the camera. He (S1) says <d>[Chinese] 你好。</d>';
    assert.deepEqual(cameraStareInDialogueRisks(bad, { dialogue: '江澈：你好。', visual: '江澈视频通话中' }), []);
    assert.deepEqual(cameraStareInDialogueRisks(bad, { dialogue: '江澈：你好。', visual: 'doorbell camera view at night' }), []);
    assert.deepEqual(cameraStareInDialogueRisks(bad, { dialogue: '江澈：你好。', visual: '对着手机自拍直播' }), []);
    // selfie stick 仅是道具，不是自拍镜头
    assert.ok(cameraStareInDialogueRisks(
      'A helper holds a selfie stick. Her face is turned toward the camera. She (S1) says <d>[Chinese] 滚开！</d>',
      { dialogue: '唐知夏：滚开！', visual: '餐厅冲突' },
    ).length > 0);
  });

  test('Rule 21D：拦截独白 0° 盯镜头与手持道具怼镜头展示，豁免合法背面朝镜头及直播/视频通话', () => {
    // 独白自言自语 0° 盯镜头
    assert.ok(cameraStareInDialogueRisks(
      'Alone in the room, his face is turned toward the camera. Jiang Che (S1), amused, says <d>[Chinese] 省事了！</d>',
      { dialogue: '江澈：省事了！', visual: '江澈独自一人看着手里的工具' },
    ).length > 0);
    // 手持道具怼向镜头（带台词 & 无台词均拦）
    assert.ok(cameraStareInDialogueRisks(
      'He is holding the phone screen toward the camera and says <d>[Chinese] 你看这个。</d>',
      { dialogue: '物业经理：你看这个。' },
    ).length > 0);
    assert.ok(cameraStareInDialogueRisks(
      'He raises the pill bottle directly to the camera beside his cheek.',
      { dialogue: '' },
    ).length > 0);
    assert.ok(cameraStareInDialogueRisks(
      'She shows a paper contract straight to the camera.',
      { dialogue: '' },
    ).length > 0);
    // 放行：否定句、合法的手机背面朝镜头、以及视频通话/直播/门铃豁免
    assert.deepEqual(cameraStareInDialogueRisks(
      'He never raises the pill bottle toward the camera; he looks down at the pill in his palm.',
      { dialogue: '江澈：就这颗。' },
    ), []);
    assert.deepEqual(cameraStareInDialogueRisks(
      'He holds the back of the phone toward the camera; the screen faces him.',
      { dialogue: '江澈：喂？' },
    ), []);
    assert.deepEqual(cameraStareInDialogueRisks(
      'He holds the phone toward the camera.',
      { visual: '江澈正在直播带货' },
    ), []);
    assert.deepEqual(cameraStareInDialogueRisks(
      'She shows the document directly to the camera.',
      { visual: 'video call screen' },
    ), []);
  });
});

describe('Rule 21C — clip-qa eyeline_camera_stare 硬伤项', () => {
  test('QA_KEYS / AUTO_NOTE_KEYS / hardKeys / CHAPTER_QA_HARD_KEYS 均含 eyeline_camera_stare', () => {
    assert.ok(QA.QA_KEYS.includes('eyeline_camera_stare'));
    assert.ok(QA.AUTO_NOTE_KEYS.includes('eyeline_camera_stare'));
    assert.ok(QA.CHAPTER_QA_HARD_KEYS.includes('eyeline_camera_stare'));
    assert.ok(RF.HARD_QA_KEYS.includes('eyeline_camera_stare'));
    assert.ok(RF.hardKeys().includes('eyeline_camera_stare'));
  });

  test('仅对非豁免的对人开口台词启用 eyeline_camera_stare，并在 fail 时触发硬拦与审片意见', () => {
    const normal = { lines: ['韩志成：你再改一下！'], eyelineExempt: false };
    assert.ok(QA.qaKeysFor(normal).includes('eyeline_camera_stare'));
    assert.match(QA.qaPrompt(normal), /看镜头／视线脱靶（eyeline_camera_stare）/);
    assert.match(QA.qaPrompt(normal), /Vlog 主播口播/);
    assert.match(QA.qaPrompt(normal), /直播带货式展示/);

    assert.ok(!QA.qaKeysFor({ lines: [] }).includes('eyeline_camera_stare'));
    assert.ok(!QA.qaKeysFor({ lines: ['江澈（心声）：完了。'] }).includes('eyeline_camera_stare'));
    assert.ok(!QA.qaKeysFor({ lines: ['王总（电话）：喂。'] }).includes('eyeline_camera_stare'));
    assert.ok(!QA.qaKeysFor({ lines: ['系统：任务开始。'] }).includes('eyeline_camera_stare'));
    assert.ok(!QA.qaKeysFor({ lines: ['江澈：大家好。'], eyelineExempt: true }).includes('eyeline_camera_stare'));

    assert.equal(QA.eyelineCameraStareExempt({ visual: '门铃猫眼画面' }), true);
    assert.equal(QA.eyelineCameraStareExempt({ videoPrompt: 'a selfie stick lowered at his side' }), false);

    const qaFail = {
      verdict: 'fail',
      items: [{ key: 'eyeline_camera_stare', ok: false, note: '第2帧韩志成直视镜头未看江澈' }],
      failed: ['看镜头／视线脱靶：第2帧韩志成直视镜头未看江澈'],
    };
    assert.equal(RF.acceptQa(qaFail).ok, false);
    assert.ok(QA.chapterHardFailures(qaFail).some((x) => x.key === 'eyeline_camera_stare'));

    const added = [];
    QA.noteQaFailures('p1', { id: 's1', idx: 41 }, 'c1', qaFail, {
      selectedForShot: () => ({ id: 'c1' }),
      add: (pid, items) => { added.push(...items); return { added: items }; },
    });
    assert.equal(added.length, 1);
    assert.match(added[0].text, /看镜头／视线脱靶/);
  });
});

describe('Rule 22 — BGM 缺失硬闸门与整章出片自动配乐衔接', () => {
  test('checkChapterBgmReady 纯函数：拦截/放行全部边界', () => {
    const onProj = { enable_bgm: true };
    const offProj = { enable_bgm: false };
    const bareCh = { id: 'ch1', title: '第1章', music_path: '', music_prompt: '{}' };

    const blocked = checkChapterBgmReady(onProj, bareCh);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'BGM_MISSING');
    assert.match(blocked.reason, /POST \/chapters\/ch1\/music\/score/);

    // music_path 存在时放行，文件丢失时拦截
    const withPath = { ...bareCh, music_path: 'assets/music/a.wav' };
    assert.equal(checkChapterBgmReady(onProj, withPath, { exists: () => true }).ok, true);
    assert.equal(checkChapterBgmReady(onProj, withPath, { exists: () => false }).ok, false);

    // silence / cues / enable_bgm=0 / allowNoBgm / whole export 放行
    assert.equal(checkChapterBgmReady(onProj, { ...bareCh, music_prompt: JSON.stringify({ music_id: 'silence' }) }).ok, true);
    assert.equal(checkChapterBgmReady(onProj, { ...bareCh, music_prompt: JSON.stringify({ music_id: '静音' }) }).ok, true);
    assert.equal(checkChapterBgmReady(onProj, { ...bareCh, music_prompt: JSON.stringify({ cues: [{ start: 0, end: 5, music_id: 'silence' }] }) }).ok, true);
    assert.equal(checkChapterBgmReady(offProj, bareCh).ok, true);
    assert.equal(checkChapterBgmReady(onProj, bareCh, { allowNoBgm: true }).ok, true);
    assert.equal(checkChapterBgmReady(onProj, null).ok, true);
  });

  test('POST /export 与 hAssembleVideo 拦截 BGM_MISSING，并支持 allow_no_bgm / silence 放行', async (t) => {
    const p = core.Projects.create({ name: 'BGM闸测试', enable_bgm: true, enable_subtitles: false });
    core.ensureProjectDirs(p.id);
    const ch = core.Chapters.create(p.id, { title: '测试章', seq: 2 });
    const dir = core.projectDir(p.id);
    const shotDir = path.join(dir, 'shots');
    fs.mkdirSync(shotDir, { recursive: true });
    const vidRel = 'shots/s1.mp4';
    const vidAbs = path.join(dir, vidRel);
    if (hasFfmpeg()) {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:d=1:r=24', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '1', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', vidAbs]);
    } else {
      fs.writeFileSync(vidAbs, 'fake');
    }
    core.Shots.create(p.id, { chapter: ch.title, idx: 1, duration: 1, visual: '黑屏测试', status: 'done', video_path: vidRel });

    // hAssembleVideo 拦截
    const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'j-bgm', chapter: ch.title });
    await assert.rejects(
      () => tools.runTool(ctx, 'assemble_video', { chapter: ch.title }),
      (e) => e && e.code === 'BGM_MISSING' && e.status === 409,
    );

    // HTTP POST /export 拦截 409 BGM_MISSING
    const server = http.createServer(async (req, res) => {
      const m = /^\/api\/projects\/([^/?]+)\/export(?:\?.*)?$/.exec(req.url);
      if (!m) { res.writeHead(404); res.end(); return; }
      const chunks = []; for await (const c of req) chunks.push(c);
      const r = new Request('http://127.0.0.1' + req.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.concat(chunks) });
      const resp = await EXPORT_POST(r, { params: Promise.resolve({ id: decodeURIComponent(m[1]) }) });
      const txt = await resp.text();
      res.writeHead(resp.status, { 'content-type': 'application/json' }); res.end(txt);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const base = 'http://127.0.0.1:' + server.address().port;

    const rBlock = await fetch(base + '/api/projects/' + p.id + '/export', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chapter: ch.title }),
    });
    const jBlock = await rBlock.json();
    assert.equal(rBlock.status, 409);
    assert.equal(jBlock.code, 'BGM_MISSING');

    // allow_no_bgm=true 或 silence 可越过 BGM_MISSING 闸门
    if (hasFfmpeg()) {
      const rAllow = await fetch(base + '/api/projects/' + p.id + '/export', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chapter: ch.title, allow_no_bgm: true }),
      });
      assert.equal(rAllow.status, 200);
      core.Chapters.update(ch.id, { music_prompt: JSON.stringify({ music_id: 'silence', caption: '测试静音' }) });
      const rSil = await fetch(base + '/api/projects/' + p.id + '/export', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chapter: ch.title }),
      });
      assert.equal(rSil.status, 200);
    }
  });

  test('startChapterVideoJob 源码衔接自动配乐，stages 明确 BGM_MISSING 提示', () => {
    const jr = fs.readFileSync(new URL('../lib/agent/job-runner.js', import.meta.url), 'utf8');
    const idx = jr.indexOf('export function startChapterVideoJob');
    const body = jr.slice(idx, idx + 4500);
    assert.match(body, /checkChapterBgmReady/);
    assert.match(body, /runTool\(ctx,\s*'generate_music'/);

    const st = fs.readFileSync(new URL('../lib/agent/stages.js', import.meta.url), 'utf8');
    assert.match(st, /BGM_MISSING/);
  });
});
