// 无台词镜去人声（总导 12-10，第2章第7镜：两个种子开头都自带人声）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-silent-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
const sv = await import('../lib/core/silent-voice.js');
const { runAudioQa } = await import('../lib/core/audio-qa.js');

const cfg = { delivery: { audioQa: 'block' } };
let n = 0;
/** 第1镜有台词，第2镜无台词；成片 2–5.5 秒（第2镜）识别出多余人声。res：第2镜的处理结果。 */
async function exportOnce(res) {
  const root = path.join(tmp, 'p' + (++n)); fs.mkdirSync(root, { recursive: true });
  const shots = [{ idx: 1, status: 'done', dialogue: '江澈：原来我还该谢谢你。' }, { idx: 2, status: 'done', dialogue: '', narration: '' }];
  const inputs = ['a.mp4', 'b.mp4'].map((f) => { const p = path.join(root, f); fs.writeFileSync(p, f); return p; });
  const sent = [];
  const run = async (clips) => { sent.push(...clips.map((c) => c.path)); return new Map(clips.map((c) => { fs.writeFileSync(c.out, 'wav'); return [c.key, { key: c.key, ...res }]; })); };
  const deps = { cfg, projectDirAbs: root, run, mux: async (v, w, o) => { assert.ok(fs.existsSync(w)); fs.writeFileSync(o, 'clean'); } };
  const call = () => sv.devoiceSilentShots({ projectId: 'x', chapter: '第2章', shots, inputs, exportRel: 'exports/f.mp4', deps });
  const r = await call();
  const asr = [{ start: 0.2, end: 1.8, text: '原来我还该谢谢你' }, { start: 2, end: 5.5, text: '成了新不是吧' }];
  const qa = await runAudioQa({ projectId: 'x', chapterTitle: '第2章', srcAbs: path.join(root, 'exports', 'f.mp4'), projectDirAbs: root, deps: {
    cfg, shots, asr: async () => asr, sliceAsr: async () => asr, durationSec: 8, dropSilent: async (_s, g) => g,
    clips: [{ idx: 1, abs: 'a', duration: 2, lead: 0 }, { idx: 2, abs: 'b', duration: 6, lead: 0 }], clipAsr: async (c) => (c.idx === 2 ? [{ start: 0, end: 2, text: '崇射清不是吧' }] : []) } });
  return { r, qa, sent, inputs, root, call };
}
const voice = { voice: true, separated: true, heard: [{ start: 0, end: 1.6, text: '崇射清不是吧', lp: -1 }], removed: [[0.55, 1.75]], method: 'demucs 分离人声', after: [], clean: true };

test('无台词镜有人声：去掉后放行，只换合成输入、不动原片，报告写清第几镜和哪一段；再导一次用缓存', async () => {
  const { r, qa, sent, inputs, root, call } = await exportOnce(voice);
  assert.deepEqual(sent, [inputs[1]], '有台词的镜不处理');
  assert.equal(r.inputs[0], inputs[0]); assert.equal(fs.readFileSync(r.inputs[1], 'utf8'), 'clean'); assert.equal(fs.readFileSync(inputs[1], 'utf8'), 'b.mp4');
  assert.equal(qa.block, false, qa.reasons.join('；'));
  const it = qa.report.silent_devoice.items[0];
  assert.equal(it.idx, 2); assert.deepEqual(it.removed, [[0.55, 1.75]]); assert.match(it.method, /demucs/); assert.match(it.note, /嘴/);
  assert.ok(!fs.readdirSync(path.join(root, 'post', 'devoice')).some((f) => f.endsWith('.wav')));
  const again = await call(); assert.equal(again.inputs[1], r.inputs[1]); assert.equal(sent.length, 1);
});

test('没去干净：用原音轨，照旧拦', async () => {
  const { r, qa, inputs } = await exportOnce({ ...voice, clean: false, after: voice.heard });
  assert.deepEqual(r.inputs, inputs); assert.equal(qa.block, true); assert.match(qa.reasons[0], /分镜外的人声/);
});

test('处理出错：不影响合成，用原音轨，照旧拦', async () => {
  const { r, qa, inputs } = await exportOnce({ error: '起不来' });
  assert.deepEqual(r.inputs, inputs); assert.equal(qa.block, true);
});

test('有台词、旁白、提示词带 <d> 的镜都不算无台词镜；别的成片的报告不认', () => {
  assert.equal(sv.isSilentShot({ dialogue: '江澈（心声）：走吧。' }), false);
  assert.equal(sv.isSilentShot({ dialogue: '', narration: '三天后' }), false);
  assert.equal(sv.isSilentShot({ dialogue: '', video_prompt_used: 'says <d>[Chinese] 你好</d>' }), false);
  assert.equal(sv.isSilentShot({ dialogue: ' ', narration: '', video_prompt: 'nobody speaks' }), true);
  const f = sv.silentVoiceReportFile(tmp, '第9章'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ export: 'exports/a.mp4', items: [] }));
  assert.ok(sv.readSilentVoiceReport(tmp, '第9章', '/x/a.mp4')); assert.equal(sv.readSilentVoiceReport(tmp, '第9章', '/x/b.mp4'), null);
});

test('真 ffmpeg 换音轨：画面帧数和时长不变', async (t) => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { t.skip('没有 ffmpeg'); return; }
  const root = path.join(tmp, 'mux'); fs.mkdirSync(root, { recursive: true }); const v = path.join(root, 'v.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=64x64:r=24:d=2', '-f', 'lavfi', '-i', 'sine=d=2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', v]);
  const run = async (clips) => { execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=2', clips[0].out]); return new Map([[clips[0].key, voice]]); };
  const r = await sv.devoiceSilentShots({ projectId: 'x', chapter: 'c', shots: [{ idx: 1 }], inputs: [v], exportRel: 'e.mp4', deps: { cfg, projectDirAbs: root, run } });
  assert.notEqual(r.inputs[0], v);
  const probe = (f) => String(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', f])).trim();
  assert.equal(probe(r.inputs[0]), probe(v));
});

test('画面里本来就有人声的无台词镜不处理；手机聊天界面、写明不说话的不算', async () => {
  const v = (visual) => sv.expectsVoice({ visual });
  assert.equal(v('保安张开胳膊把人群往后推'), true);
  assert.equal(v('程晓棠还在兴致勃勃地说聚会的事，声音被商场嘈杂盖住听不清'), true);
  assert.equal(v('两桌食客低声聊天'), true);
  assert.equal(v('手机聊天界面，聊天框里弹出一条消息'), false);
  assert.equal(v('停在江澈愣住的脸上，一动不动，不说话'), false);
  assert.equal(v('听着电话里的解释，她翻了个白眼，一声不吐'), false);
  const root = path.join(tmp, 'crowd'); fs.mkdirSync(root, { recursive: true }); const f = path.join(root, 'a.mp4'); fs.writeFileSync(f, 'x');
  const r = await sv.devoiceSilentShots({ projectId: 'x', chapter: 'c', shots: [{ idx: 5, visual: '人群往外退' }], inputs: [f], exportRel: 'e.mp4', deps: { cfg, projectDirAbs: root, run: async () => { throw new Error('不该跑'); } } });
  assert.deepEqual(r.inputs, [f]); assert.equal(r.error, ''); assert.match(r.items[0].skipped, /本来就有人声/);
});

test('带承接段的镜：查的是剪掉开头 22 帧之后的音轨，承接段里上一镜的台词不算本镜人声', async (t) => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { t.skip('没有 ffmpeg'); return; }
  const { assemblyInputsFor } = await import('../lib/core/lead-in.js');
  const root = path.join(tmp, 'lead'); fs.mkdirSync(root, { recursive: true }); const raw = path.join(root, 'raw.mp4');
  // 前 22 帧有声（当作上一镜的台词），后面静音
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=64x64:r=24:d=3', '-f', 'lavfi', '-i', 'sine=d=3', '-af', "volume=0:enable='gte(t,0.9)'", '-pix_fmt', 'yuv420p', '-c:a', 'aac', raw]);
  const loud = (f, d) => { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-t', String(d), '-ac', '1', '-ar', '8000', '-f', 's16le', '-']); let m = 0; for (let i = 0; i + 1 < b.length; i += 2) m = Math.max(m, Math.abs(b.readInt16LE(i))); return m > 1500; };
  assert.equal(loud(raw, 0.8), true);
  const shots = [{ idx: 5, video_path: raw }];
  const inputs = await assemblyInputsFor(shots, (p) => p, () => 22);
  const seen = [];
  const run = async (clips) => new Map(clips.map((c) => { seen.push(c.path); return [c.key, { voice: loud(c.path, 2), separated: true }]; }));
  const r = await sv.devoiceSilentShots({ projectId: 'x', chapter: 'c', shots, inputs, exportRel: 'e.mp4', deps: { cfg, projectDirAbs: root, run } });
  assert.notEqual(seen[0], raw); assert.equal(seen[0], inputs[0]); assert.equal(r.items[0].voice, false); assert.deepEqual(r.inputs, inputs);
});

test('三个合成入口都先剪承接段再去人声', () => {
  for (const f of ['../lib/agent/tools.js', '../app/api/projects/[id]/export/route.js']) {
    const s = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    for (let i = s.indexOf('await devoiceSilentShots('); i >= 0; i = s.indexOf('await devoiceSilentShots(', i + 1)) {
      const before = s.slice(Math.max(0, i - 6000), i); assert.ok(before.lastIndexOf('inputs = ') > 0 && /inputs = \(?await assemblyInputsFor\(/.test(before), f);
    }
  }
});

test('拿不准是不是人声（识别成片尾套话）：不动音轨，也不拿它放行，仍按原来的核对', async () => {
  const { r, qa, inputs } = await exportOnce({ voice: false, separated: true, unsure: true });
  assert.deepEqual(r.inputs, inputs); assert.equal(qa.block, true);
});

const PY = process.env.IC_SUBTITLE_PY || 'C:/tmp_infinite_creation/infinite-creation/data/subtitle/venv/Scripts/python.exe';
/** 1–2 秒处有一段「人声」的 4 秒音轨；turbo / large-v3 听到的由 cases 给。返回 [voice, unsure, clean, 有没有出音轨, 有没有 one_model]。 */
function runProcess(cases) {
  const code = `
import sys, json, numpy as np
sys.path.insert(0, sys.argv[1]); import silent_voice as s
n = s.SR * 4; v = np.zeros((2, n), np.float32); v[:, s.SR:2 * s.SR] = 0.2 * np.sin(np.arange(s.SR) * 0.06); amb = np.full((2, n), 1e-4, np.float32)
sep = lambda x: x - amb if np.abs(x - amb).max() > 0.05 else np.zeros_like(x)
seg = lambda t: [{"start": i * 2, "end": i * 2 + 2, "text": z, "lp": -0.48} for i, z in enumerate(t)]
out = []
for a, b in json.loads(sys.argv[2]):
    sec = None if b is None else (lambda parts: [seg(b) for _ in parts])
    if b == ['ERR']:
        def sec(parts): raise RuntimeError('起不来')
    r, y = s.process(v + amb, lambda x: seg(a), sep, sec)
    out.append([r["voice"], r.get("unsure", False), r.get("clean"), y is not None, bool(r.get("one_model"))])
print(json.dumps(out))
`;
  return JSON.parse(String(execFileSync(PY, ['-c', code, path.resolve('scripts/subtitle'), JSON.stringify(cases)])));
}

test('真人声两个模型都听出一句话 → 去掉（第2章第7镜）', (t) => {
  if (!fs.existsSync(PY)) { t.skip('没有字幕环境'); return; }
  assert.deepEqual(runProcess([[['仇著慶不是嗎?'], ['丑者庆不是吗']]]), [[true, false, true, true, false]]);
});

test('叹气、喘气、片尾套话、固定间隔重复的编造 → 不去（第2章第15镜、第8章第5镜）', (t) => {
  if (!fs.existsSync(PY)) { t.skip('没有字幕环境'); return; }
  const keep = [false, false, null, false, false]; const unsure = [false, true, null, false, false];
  const r = runProcess([[['呼'], ['呼']], [['Shh.'], []], [['字幕志愿者 杨茜茜'], ['谢谢观看']], [Array(6).fill('我可以做的'), Array(6).fill('我可以做的')]]);
  assert.deepEqual(r, [keep, keep, unsure, keep]);
});

test('只有一个模型听出话、第二个没装或起不来 → 保留原音，记拿不准、写进报告', (t) => {
  if (!fs.existsSync(PY)) { t.skip('没有字幕环境'); return; }
  const one = [false, true, null, false, true];
  assert.deepEqual(runProcess([[['我去找你'], []], [['我去找你'], ['呼']], [['我去找你'], Array(3).fill('我可以做的')], [['我去找你'], null], [['我去找你'], ['ERR']]]), [one, one, one, one, one]);
});

test('响亮多音节惊呼（EP15 #29「哎呀」-11.6dB）：双模型复核后去掉；轻声/单字/重复笑声/叹气保留', (t) => {
  if (!fs.existsSync(PY)) { t.skip('没有字幕环境'); return; }
  const code = `
import sys, json, numpy as np
sys.path.insert(0, sys.argv[1]); import silent_voice as s
def run_one(amp, a, b):
    n = s.SR * 4; v = np.zeros((2, n), np.float32); v[:, s.SR:2 * s.SR] = amp * np.sin(np.arange(s.SR) * 0.06); amb = np.full((2, n), 1e-4, np.float32)
    sep = lambda x: x - amb if np.abs(x - amb).max() > 0.01 else np.zeros_like(x)
    seg = lambda t: [{"start": 0.0, "end": 0.8, "text": t, "lp": -0.96}]
    r, y = s.process(v + amb, lambda x: seg(a), sep, lambda parts: [seg(b) for _ in parts])
    return [r["voice"], r.get("clean"), y is not None]
out = {
    "loud_excl_mixed": run_one(0.35, "哎呀", "阿妞"),
    "loud_excl_same": run_one(0.35, "哇哦", "哇哦"),
    "soft_excl": run_one(0.03, "哎呀", "阿妞"),
    "loud_single_sigh": run_one(0.35, "呼", "呼"),
    "loud_repeat_laugh": run_one(0.35, "哈哈哈", "哈哈哈"),
    "loud_repeat_ah": run_one(0.35, "啊啊", "啊啊"),
    "loud_excl_one_model": run_one(0.35, "哎呀", ""),
}
print(json.dumps(out))
`;
  const r = JSON.parse(String(execFileSync(PY, ['-c', code, path.resolve('scripts/subtitle')])));
  assert.deepEqual(r.loud_excl_mixed, [true, true, true]);
  assert.deepEqual(r.loud_excl_same, [true, true, true]);
  assert.deepEqual(r.soft_excl, [false, null, false]);
  assert.deepEqual(r.loud_single_sigh, [false, null, false]);
  assert.deepEqual(r.loud_repeat_laugh, [false, null, false]);
  assert.deepEqual(r.loud_repeat_ah, [false, null, false]);
  assert.deepEqual(r.loud_excl_one_model, [false, null, false]);
});
