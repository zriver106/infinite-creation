// 批量重出队列（12-14）：多章无意见重出（同时 2 章），重启续接。看队列进度、停、移出、调先后；从「验收不过的镜单」勾镜加进来，也可手填章和镜号。
// 审片意见页、问题表也能勾镜加进同一个队列（review-notes action:'batch'）。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronsUp, ListPlus, RefreshCw, Square, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { Badge, Button, Checkbox, Field, Input } from './ui.jsx';
import { Modal } from './overlays.jsx';
import { useToast } from './toast.jsx';

export const ITEM_ST = { pending: ['排队', 'neutral'], running: ['在跑', 'accent'], done: ['跑完', 'success'], failed: ['失败', 'danger'], cancelled: ['取消', 'warning'], removed: ['移出', 'neutral'], nothing: ['没有要做的', 'neutral'], start_failed: ['起不来', 'danger'], interrupted: ['重启打断', 'danger'], stopped: ['停掉', 'warning'] };
const chNo = (t) => Number(String(t).replace(/[^\d]/g, '')) || 0;

/** 加进队列：items [{ chapter, idxs?|shot_ids? }]。返回后端结果，失败抛错。 */
export async function addToBatchQueue(projectId, items, { exportAfter = true, source = '' } = {}) {
  return api.post('/api/projects/' + projectId + '/review-notes', { action: 'batch', items, rule_only: true, export: exportAfter, source });
}
export function batchAddText(r) {
  return '已加进批量重出：新排 ' + (r.added || 0) + ' 章' + (r.merged ? '，并进已排的 ' + r.merged + ' 章' : '') + (r.duplicate ? '，' + r.duplicate + ' 条已在队列' : '') + (r.bad && r.bad.length ? '；没加上：' + r.bad.join('；') : '');
}

export function BatchStatus({ batch, onEdit }) {
  if (!batch) return <div className="text-[var(--fg-4)]">现在没有在跑的批量重出。</div>;
  const items = (batch.checkpoint && batch.checkpoint.items) || [];
  return (
    <div className="flex flex-col gap-1.5" data-batch={batch.id}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={batch.status === 'running' ? 'accent' : batch.status === 'done' ? 'success' : 'warning'}>{batch.status === 'running' ? '在跑' : batch.status === 'done' ? '跑完' : batch.status}</Badge>
        <span className="text-[var(--fg-2)]">{batch.phase}</span>
        <span className="min-w-0 flex-1 break-words text-[var(--fg-3)]">{batch.detail}</span>
        <span className="text-[10px] text-[var(--fg-4)]">{String(batch.id).slice(0, 8)}</span>
      </div>
      <div className="max-h-[220px] overflow-auto rounded border border-[var(--line)]">
        {items.map((it) => (
          <div key={it.id} className="flex items-start gap-2 border-t border-[var(--line)] p-1.5 first:border-t-0" data-batch-item={it.chapter}>
            <span className="w-14 shrink-0 font-medium">{it.chapter}</span>
            <span className="w-28 shrink-0 text-[var(--fg-3)]">{it.idxs && it.idxs.length ? '镜 ' + it.idxs.join('、') : it.shot_ids && it.shot_ids.length ? it.shot_ids.length + ' 镜' : '本章待处理意见'}</span>
            <Badge tone={(ITEM_ST[it.state] || [])[1] || 'neutral'}>{(ITEM_ST[it.state] || [it.state])[0]}</Badge>
            {it.job ? <span className="shrink-0 text-[10px] text-[var(--fg-4)]" title={(it.jobs || []).join(' → ')}>{String(it.job).slice(0, 8)}{(it.jobs || []).length > 1 ? '（续接 ' + ((it.jobs || []).length - 1) + ' 次）' : ''}</span> : null}
            <span className="min-w-0 flex-1 break-words text-[11px] text-[var(--fg-3)]">{it.note || it.last_error || ''}</span>
            {onEdit && it.state === 'pending' && batch.status === 'running' ? (
              <span className="flex shrink-0 gap-0.5" data-batch-edit={it.chapter}>
                <button type="button" title="挪到最前" className="rounded p-0.5 hover:bg-[var(--bg-3)]" onClick={() => onEdit(it, 'first')}><ChevronsUp size={13} /></button>
                <button type="button" title="上移" className="rounded p-0.5 hover:bg-[var(--bg-3)]" onClick={() => onEdit(it, 'up')}><ArrowUp size={13} /></button>
                <button type="button" title="下移" className="rounded p-0.5 hover:bg-[var(--bg-3)]" onClick={() => onEdit(it, 'down')}><ArrowDown size={13} /></button>
                <button type="button" title="移出队列" className="rounded p-0.5 text-[var(--danger)] hover:bg-[var(--bg-3)]" onClick={() => onEdit(it, 'remove')}><X size={13} /></button>
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function BatchFixDialog({ projectId, onClose }) {
  const toast = useToast();
  const base = '/api/projects/' + projectId + '/review-notes';
  const [st, setSt] = useState(null);
  const [fails, setFails] = useState(null);
  const [pick, setPick] = useState({});
  const [exp, setExp] = useState(true);
  const [busy, setBusy] = useState('');
  const [ch, setCh] = useState('');
  const [idx, setIdx] = useState('');
  const load = useCallback(async () => { try { setSt(await api.get(base + '?batch=1')); } catch (e) { toast.error(e.message); } }, [base, toast]);
  const loadFails = useCallback(async () => { try { setFails((await api.get(base + '?qa_fails=1')).shots || []); } catch (e) { toast.error(e.message); } }, [base, toast]);
  useEffect(() => { load(); loadFails(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load, loadFails]);
  const groups = useMemo(() => {
    const m = new Map();
    for (const s of fails || []) { if (!m.has(s.chapter)) m.set(s.chapter, []); m.get(s.chapter).push(s); }
    return [...m.entries()].sort((a, b) => chNo(a[0]) - chNo(b[0]));
  }, [fails]);
  const picked = (fails || []).filter((s) => pick[s.shot_id]);
  const add = async (items, key) => {
    setBusy(key);
    try { const r = await addToBatchQueue(projectId, items, { exportAfter: exp, source: '批量重出页' }); toast.info(batchAddText(r)); setPick({}); await load(); }
    catch (e) { toast.error(e.message); } finally { setBusy(''); }
  };
  const addPicked = () => {
    const by = new Map();
    for (const s of picked) { if (!by.has(s.chapter)) by.set(s.chapter, []); by.get(s.chapter).push(s.shot_id); }
    return add([...by.entries()].map(([chapter, shot_ids]) => ({ chapter, shot_ids })), 'pick');
  };
  const batch = st && st.batch;
  const last = !batch && st && st.recent && st.recent[0];
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} size="lg" title="批量重出（按章串行）"
      description="勾镜加进队列：IC 按现行规则书重写这些镜再出片、验收、选用；一章跑完才起下一章，上线重启后自动接着跑。勾了「都过了就导出」的章，本章都选上新片就导出覆盖交付。"
      footer={<>
        <Checkbox className="shrink-0 whitespace-nowrap" checked={exp} onChange={setExp} label="都过了就导出（覆盖交付）" />
        <Button variant="ghost" size="md" onClick={() => { load(); loadFails(); }}><RefreshCw size={13} /></Button>
        <Button variant="secondary" size="md" disabled={!batch || !!busy || (batch.checkpoint && batch.checkpoint.stop)} loading={busy === 'stop'}
          onClick={async () => { setBusy('stop'); try { await api.post(base, { action: 'batch_stop' }); toast.info('正在跑的这章跑完就停'); await load(); } catch (e) { toast.error(e.message); } finally { setBusy(''); } }}>
          <Square size={12} /> 停止队列
        </Button>
        <Button variant="primary" size="md" disabled={!picked.length || !!busy} loading={busy === 'pick'} onClick={addPicked} data-add-picked>
          <ListPlus size={13} /> 勾选的 {picked.length} 镜加进队列
        </Button>
      </>}>
      <div className="flex flex-col gap-3 text-[12px]">
        <section>
          <div className="mb-1 font-semibold">队列</div>
          <BatchStatus batch={batch || last || null} onEdit={async (it, op) => {
            if (op === 'remove' && !window.confirm('把「' + it.chapter + '」移出队列？')) return;
            try { await api.post(base, { action: 'batch_edit', item: it.id, op }); await load(); } catch (e) { toast.error(e.message); }
          }} />
        </section>
        <section>
          <div className="mb-1 flex items-center gap-2 font-semibold">验收不过的镜<span className="font-normal text-[var(--fg-4)]">（选用片验收硬项没过；{fails ? fails.length + ' 镜' : '读取中'}）</span></div>
          <div className="max-h-[300px] overflow-auto rounded border border-[var(--line)]" data-qa-fails>
            {groups.length ? groups.map(([chapter, list]) => {
              const all = list.every((s) => pick[s.shot_id]); const some = list.some((s) => pick[s.shot_id]);
              return (
                <div key={chapter} className="border-t border-[var(--line)] p-1.5 first:border-t-0">
                  <Checkbox checked={all} indeterminate={some && !all} onChange={(v) => setPick((p) => { const n = { ...p }; for (const s of list) n[s.shot_id] = v; return n; })} label={<b>{chapter}（{list.length} 镜）</b>} />
                  {list.map((s) => (
                    <div key={s.shot_id} className="ml-6 mt-1 flex items-start gap-2" data-fail-shot={chapter + '-' + s.idx}>
                      <Checkbox checked={!!pick[s.shot_id]} onChange={(v) => setPick((p) => ({ ...p, [s.shot_id]: v }))} label={'镜 ' + s.idx} />
                      <span className="min-w-0 flex-1 break-words text-[11px] text-[var(--fg-3)]">{s.failed.join('；')}</span>
                    </div>
                  ))}
                </div>
              );
            }) : <div className="p-3 text-[var(--fg-4)]">{fails ? '没有验收不过的镜。' : '读取中…'}</div>}
          </div>
        </section>
        <div className="flex items-end gap-2">
          <Field label="章" className="w-24"><Input value={ch} onChange={(e) => setCh(e.target.value)} placeholder="第8章" /></Field>
          <Field label="镜号（逗号隔开；不填 = 本章待处理意见）" className="flex-1"><Input value={idx} onChange={(e) => setIdx(e.target.value)} placeholder="11, 13, 14" /></Field>
          <Button variant="secondary" size="md" disabled={!ch.trim() || !!busy} loading={busy === 'manual'}
            onClick={() => add([{ chapter: /章$/.test(ch.trim()) ? ch.trim() : '第' + ch.trim() + '章', idxs: idx.split(/[,，、\s]+/).map(Number).filter((x) => x > 0) }], 'manual').then(() => { setCh(''); setIdx(''); })}>加进队列</Button>
        </div>
      </div>
    </Modal>
  );
}
