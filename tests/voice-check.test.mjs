import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeVoiceConsistency, checkVoiceSingleSpeaker, checkVoiceRefOverlap } from '../lib/core/voice-check.js';

const SR = 16000;
function makeTone(freqHz, durSec, amp = 0.35) {
  const n = Math.round(SR * durSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / SR);
  return out;
}
function concat(...parts) {
  const total = parts.reduce((a, b) => a + b.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

test('Rule 10 (analyzeVoiceConsistency): 双音域拼接录音（95Hz + 206Hz）精准报警，单人自然起伏与单段放行', () => {
  const silence = new Float32Array(Math.round(SR * 0.6));
  // 模拟 EP16 #2 拼接污染：前 1.2s 95Hz + 0.6s 静音 + 后 1.2s 206Hz
  const spliced = concat(makeTone(95, 1.2), silence, makeTone(206, 1.2));
  const rBad = analyzeVoiceConsistency(spliced, SR);
  assert.equal(rBad.ok, false);
  assert.equal(rBad.singleSpeaker, false);
  assert.equal(rBad.segments.length, 2);
  assert.ok(rBad.pitchRatio > 1.6, 'pitchRatio 应 >1.6，实际=' + rBad.pitchRatio);
  assert.match(rBad.warning, /双人\/双音域/);

  // 同人自然语调起伏（125Hz + 150Hz → 1.2x <= 1.6x）→ 放行
  const samePerson = concat(makeTone(125, 1.2), silence, makeTone(150, 1.2));
  const rOk = analyzeVoiceConsistency(samePerson, SR);
  assert.equal(rOk.ok, true);
  assert.equal(rOk.singleSpeaker, true);
  assert.ok(rOk.pitchRatio <= 1.6);

  // 单段录音（无长静音切分）→ 放行
  const singleSeg = makeTone(140, 2.0);
  assert.equal(analyzeVoiceConsistency(singleSeg, SR).ok, true);
});

test('Rule 10 (checkVoiceSingleSpeaker): 文件不存在跳过，注入 decode 正常返回污染结论', async () => {
  const miss = await checkVoiceSingleSpeaker(path.join(os.tmpdir(), 'no-such-voice-' + Date.now() + '.wav'));
  assert.equal(miss.ok, true);
  assert.equal(miss.skipped, true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-vchk-'));
  try {
    const f = path.join(tmp, 'test.wav');
    fs.writeFileSync(f, 'stub');
    const silence = new Float32Array(Math.round(SR * 0.5));
    const res = await checkVoiceSingleSpeaker(f, {
      decode: async () => concat(makeTone(100, 1.0), silence, makeTone(220, 1.0)),
    });
    assert.equal(res.skipped, false);
    assert.equal(res.ok, false);
    assert.equal(res.singleSpeaker, false);
    assert.ok(res.pitchRatio > 2.0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Rule 11 (checkVoiceRefOverlap): 禁止原台词片段或文本重叠作为全局 voice_ref', () => {
  const clipHit = checkVoiceRefOverlap({ voiceRef: 'assets/voice/shot12_abc123.wav', voiceDesc: '自然男声' });
  assert.equal(clipHit.ok, false);
  assert.equal(clipHit.suspiciousSource, true);
  assert.match(clipHit.warning, /E-006/);

  const ovHit = checkVoiceRefOverlap({
    voiceRef: 'assets/voice/heqihang_dry.wav',
    voiceText: '那你接下来有什么打算？要不来魔都吧。',
    shotDialogues: ['何启航：那你接下来有什么打算？咱哥俩一起做。'],
  });
  assert.equal(ovHit.ok, false);
  assert.equal(ovHit.overlapped, true);
  assert.ok(ovHit.matched.length > 0);

  const clean = checkVoiceRefOverlap({
    voiceRef: 'assets/voice/heqihang_clean.wav',
    voiceDesc: '自然中音区纯净干声',
    voiceText: '今天天气不错，窗外风很轻。',
    shotDialogues: ['何启航：那你接下来有什么打算？'],
  });
  assert.equal(clean.ok, true);
  assert.equal(clean.warning, '');
});
