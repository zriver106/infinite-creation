import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { Badge, Button } from './ui.jsx';
import { Modal } from './overlays.jsx';
import LongText from './LongText.jsx';
import { useToast } from './toast.jsx';

/** 本镜提示词历史稿：看每一稿、恢复到某一稿（不出片，恢复也记进历史）。 */
export default function PromptHistory({ projectId, shot, canRestore, onClose, onRestored }) {
  const [list, setList] = useState(null);
  const [open, setOpen] = useState('');
  const [busy, setBusy] = useState('');
  const toast = useToast();
  const base = shot ? '/api/projects/' + projectId + '/shots/' + shot.id + '/prompt-history' : '';
  useEffect(() => {
    setList(null); setOpen('');
    if (base) api.get(base).then((r) => setList(r.versions || [])).catch((e) => { toast.error(e.message); setList([]); });
  }, [base]);
  const restore = async (v) => {
    setBusy(v.id);
    try { const s = await api.post(base, { id: v.id }); toast.success('已恢复这一稿，没有出片'); onRestored(s); onClose(); } catch (e) { toast.error(e.message); } finally { setBusy(''); }
  };
  return (
    <Modal open={!!shot} onOpenChange={(o) => !o && onClose()} size="lg" title={shot ? '提示词历史稿 · 第 ' + shot.idx + ' 镜' : ''} description="恢复只换提示词，不出片，已出的视频不动。">
      {list === null ? <p className="m-0 text-[12px] text-[var(--fg-4)]">读取中…</p> : null}
      {list && !list.length ? <p className="m-0 text-[12px] text-[var(--fg-4)]">还没有历史稿</p> : null}
      <div className="flex flex-col gap-2">
        {(list || []).map((v) => (
          <section key={v.id} className="rounded-lg border border-[var(--line)] px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--fg-2)]">
              <span className="font-mono text-[11px]">{new Date(v.ts).toLocaleString('zh-CN', { hour12: false })}</span>
              <span>{v.label}</span>
              <span className="text-[var(--fg-4)]">{v.chars} 字</span>
              {v.is_current ? <Badge tone="success">现在用的</Badge> : null}
              <span className="ml-auto flex gap-1.5">
                <Button variant="ghost" size="xs" onClick={() => setOpen(open === v.id ? '' : v.id)}>{open === v.id ? '收起' : '看全文'}</Button>
                {canRestore && !v.is_current ? <Button variant="secondary" size="xs" loading={busy === v.id} disabled={!!busy} onClick={() => restore(v)}>恢复这一稿</Button> : null}
              </span>
            </div>
            {v.requirement ? <p className="m-0 mt-1.5 text-[11.5px] leading-relaxed text-[var(--fg-3)]">修改要求：{v.requirement}</p> : null}
            {v.diff ? <p className="m-0 mt-1 text-[11.5px] leading-relaxed text-[var(--fg-3)]">上一稿 {v.diff.total} 句，改了 {v.diff.changed} 句{v.diff.lost.length ? <span className="text-[var(--danger)]">；少了 {v.diff.lost.join('、')}</span> : null}</p> : null}
            {open === v.id ? <div className="mt-2 text-[11px]"><LongText readOnly value={v.video_prompt} defaultMode="plain" /></div> : null}
          </section>
        ))}
      </div>
    </Modal>
  );
}
