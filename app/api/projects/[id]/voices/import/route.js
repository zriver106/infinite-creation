// 从参考项目导入音色（Andy 11-26「音色优先拿 v2 的来用」）。
// POST {}                                       → 本项目没音色的人物，逐个按同名找现成音色导入（本项目已归档的旧人物 → 登记过的参考项目）
// POST { asset_id, from_asset_id?, overwrite? } → 给一个人物导入（可指定来源人物；overwrite=true 覆盖已有音色）
import { NextResponse } from 'next/server';
import path from 'node:path';
import { Assets, Projects, projectDir, withWriteContext } from '@/lib/core/index.js';
import { importVoice, importMissingVoices, checkVoiceSingleSpeaker, checkVoiceRefOverlap } from '@/lib/core/voice-import.js';

export const dynamic = 'force-dynamic';

async function attachVoiceWarnings(projectId, results) {
  const out = [];
  for (const r of results || []) {
    if (r && r.imported && r.voice_ref) {
      const chk = await checkVoiceSingleSpeaker(path.join(projectDir(projectId), r.voice_ref));
      const asset = r.asset_id ? Assets.get(r.asset_id) : null;
      const ov = checkVoiceRefOverlap({ voiceRef: r.voice_ref, voiceDesc: asset ? asset.voice_desc : '' });
      const warns = [chk && !chk.singleSpeaker ? chk.warning : '', ov && !ov.ok ? ov.warning : ''].filter(Boolean);
      out.push(warns.length ? { ...r, voice_warning: warns.join('；'), ...(chk && !chk.singleSpeaker ? { voice_check: chk } : {}), ...(ov && !ov.ok ? { voice_overlap: ov } : {}) } : r);
    } else {
      out.push(r);
    }
  }
  return out;
}

export async function POST(req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const raw = withWriteContext('POST /api/projects/:id/voices/import', () => {
    try {
      if (body.asset_id) return { ok: true, results: [importVoice(id, String(body.asset_id), { fromAssetId: String(body.from_asset_id || ''), overwrite: body.overwrite === true })] };
      return { ok: true, results: importMissingVoices(id) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  if (!raw.ok) return NextResponse.json({ error: raw.error }, { status: 400 });
  return NextResponse.json({ results: await attachVoiceWarnings(id, raw.results) });
}
