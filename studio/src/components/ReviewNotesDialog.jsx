// 审片意见（12-12）：本章审片看到的「镜号＋现象」——看、加、关；一键「按审片意见重出」（IC 按现行规则书重写 → 出片 → 验收 → 选用 → 可选导出）。
import { useCallback, useEffect, useState } from 'react';
import { ListPlus, RefreshCw, Wand2 } from 'lucide-react';
import { addToBatchQueue, batchAddText } from './BatchFixDialog.jsx';
import { api } from '../lib/api.js';
import { Badge, Button, Checkbox, Field, Input, Textarea } from './ui.jsx';
import { Modal } from './overlays.jsx';
import { useToast } from './toast.jsx';

const ST = { open: ['待处理', 'warning'], rewriting: ['重写中', 'accent'], rendering: ['出片中', 'accent'], selected: ['已选用新片', 'success'], qa_fail: ['新片验收没过', 'danger'], blocked: ['上一镜没过', 'danger'], waiting_master: ['等母版审过', 'warning'], fallback: ['两轮没过·已选最轻', 'danger'], waiting_prev: ['等上一镜', 'warning'], stale_shot: ['镜已作废', 'neutral'], closed: ['已关闭', 'neutral'] };

export default function ReviewNotesDialog({ projectId, chapter, onClose }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [exp, setExp] = useState(true);
  const [idx, setIdx] = useState('');
  const [text, setText] = useState('');
  const [md, setMd] = useState('');
  const [ruleIdx, setRuleIdx] = useState('');
  const [pick, setPick] = useState({});
  const base = '/api/projects/' + projectId + '/review-notes';
  const load = useCallback(async () => {
    try { setData(await api.get(base + '?chapter=' + encodeURIComponent(chapter.title))); } catch (e) { toast.error(e.message); }
  }, [base, chapter.title, toast]);
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, [load]);
  const post = async (key, body, ok) => {
    setBusy(key);
    try { const r = await api.post(base, body); if (ok) toast.info(ok(r)); await load(); } catch (e) { toast.error(e.message); } finally { setBusy(''); }
  };
  const notes = (data && data.notes) || [];
  const pending = notes.filter((n) => ['open', 'qa_fail', 'blocked', 'waiting_master', 'waiting_prev', 'rewriting', 'rendering'].includes(n.status));
  const run = (data && data.running || []).find((j) => j.chapter === chapter.title);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} size="lg" title={'审片意见 · ' + chapter.title}
      description="审片看到的现象进 IC 存档；「按审片意见重出」：IC 按现行规则书重写这些镜（只给现象，不给修法）→ 出片（旧片保留）→ 成片验收（含这些现象还在不在）→ 过了自动选用，承接的下一镜跟着重出。"
      footer={<>
        <Checkbox className="shrink-0 whitespace-nowrap" checked={exp} onChange={setExp} label="都解决了就导出（覆盖交付）" />
        <Button variant="ghost" size="md" onClick={load}><RefreshCw size={13} /></Button>
        <Button variant="primary" size="md" disabled={(!pending.length && !(chapter.leadInStale && chapter.leadInStale.length)) || !!run || !!busy} loading={busy === 'fix'} onClick={() => post('fix', { action: 'fix', chapter: chapter.title, export: exp }, (r) => '已起「按审片意见重出」：' + r.notes + ' 条')}>
          <Wand2 size={13} /> 按审片意见重出（{pending.length} 条）
        </Button>
        <Button variant="secondary" size="md" title="不带意见，只按现行规则书重写提示词再出片；意见只给验收核对毛病还在不在。填了下面的镜号就只做这些镜，不填就做所有待处理意见的镜" disabled={(!pending.length && !ruleIdx.trim()) || !!run || !!busy} loading={busy === 'rule'} onClick={() => post('rule', { action: 'fix', chapter: chapter.title, rule_only: true, export: exp, ...(ruleIdx.trim() ? { idxs: ruleIdx.trim() } : {}) }, (r) => '已起「按现行规则重写并出片」' + (ruleIdx.trim() ? '：镜 ' + ruleIdx.trim() : '：' + r.notes + ' 条意见的镜'))}>
          <Wand2 size={13} /> 按现行规则重写并出片
        </Button>
        <Button variant="secondary" size="md" data-add-batch title="加进多章批量重出队列：按章串行、重启续接；勾了意见就只做这些镜，没勾就按上面填的镜号，都没有就做本章所有待处理意见的镜" disabled={(!pending.length && !Object.values(pick).some(Boolean) && !ruleIdx.trim()) || !!busy} loading={busy === 'batch'}
          onClick={async () => { setBusy('batch'); try { const ids = [...new Set(notes.filter((n) => pick[n.id]).map((n) => n.shot_id).filter(Boolean))]; const typed = ruleIdx.split(/[,，、\s]+/).map(Number).filter((x) => x > 0); const r = await addToBatchQueue(projectId, [{ chapter: chapter.title, ...(ids.length ? { shot_ids: ids } : typed.length ? { idxs: typed } : {}) }], { exportAfter: exp, source: '审片意见页' }); toast.info(batchAddText(r)); setPick({}); } catch (e) { toast.error(e.message); } finally { setBusy(''); } }}>
          <ListPlus size={13} /> 加进批量队列{Object.values(pick).some(Boolean) ? '（勾选 ' + Object.values(pick).filter(Boolean).length + ' 条）' : ''}
        </Button>
      </>}>
      <div className="flex flex-col gap-3 text-[12px]">
        {run ? <div className="rounded border border-[var(--line)] p-2 text-[var(--fg-2)]">进行中：{run.phase} {run.detail}</div> : null}
        <div className="max-h-[360px] overflow-auto rounded border border-[var(--line)]">
          {notes.length ? notes.map((n) => (
            <div key={n.id} className="flex gap-2 border-t border-[var(--line)] p-2 first:border-t-0">
              <div className="shrink-0 pt-0.5"><Checkbox checked={!!pick[n.id]} onChange={(v) => setPick((p) => ({ ...p, [n.id]: v }))} /></div>
              <div className="w-12 shrink-0 text-[var(--fg-3)]">镜 {n.idx}{n.level ? <div><Badge tone={n.level === 'A' || n.source === 'clip-qa' ? 'danger' : 'warning'}>{n.source === 'clip-qa' ? '验收' : n.level}</Badge></div> : null}</div>
              <div className="min-w-0 flex-1">
                <div className="break-words text-[var(--fg)]">{n.text}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--fg-4)]">
                  <Badge tone={(ST[n.status] || [])[1] || 'neutral'}>{(ST[n.status] || [n.status])[0]}</Badge>
                  {n.category ? <span>{n.category}</span> : null}
                  {n.result && n.result.why ? <span className="text-[var(--danger)]">{String(n.result.why).slice(0, 160)}</span> : null}
                  {n.result && n.result.warn && n.result.warn.length ? <span title={n.result.warn.join('\n')}>提醒 {n.result.warn.length} 项</span> : null}
                </div>
              </div>
              <div className="shrink-0">
                {n.status === 'closed' || n.status === 'selected'
                  ? <Button variant="ghost" size="xs" disabled={!!busy} onClick={() => post('re' + n.id, { action: 'reopen', note_id: n.id, reason: '页面上重新打开' })}>重新打开</Button>
                  : <Button variant="ghost" size="xs" disabled={!!busy} onClick={() => post('c' + n.id, { action: 'close', note_id: n.id, reason: '页面上人工关闭' })}>关闭</Button>}
              </div>
            </div>
          )) : <div className="p-3 text-[var(--fg-4)]">本章还没有审片意见。</div>}
        </div>
        <Field label="按现行规则重写并出片：镜号（可多个，用逗号隔开；不填 = 所有待处理意见的镜）"><Input value={ruleIdx} onChange={(e) => setRuleIdx(e.target.value)} placeholder="例：1, 23, 24" /></Field>
        <div className="flex items-end gap-2">
          <Field label="镜号" className="w-20"><Input value={idx} onChange={(e) => setIdx(e.target.value)} /></Field>
          <Field label="现象（看到什么，不写修法）" className="flex-1"><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="例：同一画面里有两个江澈，一个过肩前景、一个中景" /></Field>
          <Button variant="secondary" size="md" disabled={!idx.trim() || !text.trim() || !!busy} loading={busy === 'add'} onClick={() => post('add', { action: 'add', notes: [{ chapter: chapter.title, idx: Number(idx), text: text.trim(), source: '页面' }] }, (r) => '加了 ' + r.added.length + ' 条' + (r.errors.length ? '；' + r.errors[0].error : '')).then(() => { setIdx(''); setText(''); })}>加一条</Button>
        </div>
        <Field label="整表导入（审片明细表：| # | 时间码 | 镜号 | 类别 | 级别 | 现象 | 依据 |，只取 A、B）">
          <Textarea rows={3} value={md} onChange={(e) => setMd(e.target.value)} />
        </Field>
        <div><Button variant="secondary" size="sm" disabled={!md.trim() || !!busy} loading={busy === 'import'} onClick={() => post('import', { action: 'import', chapter: chapter.title, markdown: md, source: '页面导入' }, (r) => '解析 ' + r.parsed + ' 条，加 ' + r.added.length + '，重复 ' + r.skipped.length + '，找不到镜 ' + r.errors.length).then(() => setMd(''))}>导入</Button></div>
      </div>
    </Modal>
  );
}
