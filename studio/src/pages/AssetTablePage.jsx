// 资产表（全局资产表 一期，总导 12-05 / Andy：「哪个资产对应第几集，什么状态，详情信息」「要有资产管理页面」）。
// 只读：按集、类型、状态、有无问题筛选；每个资产看主图、描述、出场的集和镜、状态、版本、被引用清单、待更新、描述和图一致性。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw, ScanEye } from 'lucide-react';
import { api } from '../lib/api.js';
import { fileUrl, fmtTime } from '../lib/format.js';
import { Badge, Button, EmptyState, Select, Spinner } from '../components/ui.jsx';
import PageHeader from '../components/PageHeader.jsx';
import { useToast } from '../components/toast.jsx';

const CAT = { character: '人物', costume: '服装', age: '年龄变体', scene: '场景', prop: '道具', voice: '音色', music: '音乐', other: '其它' };
const STATE_TONE = { 定稿: 'success', 待审: 'info', 待出图: 'neutral', 缺图: 'danger', 作废: 'neutral' };

export default function AssetTablePage({ projectId }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [ep, setEp] = useState('');
  const [cat, setCat] = useState('');
  const [state, setState] = useState('');
  const [onlyIssues, setOnlyIssues] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const pidRef = useRef(projectId); pidRef.current = projectId;

  const load = useCallback(() => {
    const pid = projectId; setLoading(true);
    return api.get('/api/projects/' + pid + '/asset-table')
      .then((r) => { if (pidRef.current === pid) setData(r); })
      .catch((e) => toast.error(e.message))
      .finally(() => setLoading(false));
  }, [projectId]);
  useEffect(() => { setData(null); load(); }, [projectId]);

  const startCheck = () => api.post('/api/projects/' + projectId + '/asset-table/check', {})
    .then((r) => { toast.success('开始核对 ' + r.total + ' 个人物/服装的描述和主图（视觉模型，后台跑，稍后刷新看结果）'); load(); })
    .catch((e) => toast.error(e.message));

  const rows = useMemo(() => {
    const all = (data && data.rows) || [];
    const kw = q.trim();
    return all.filter((r) => (!ep || r.chapters.includes(Number(ep)))
      && (!cat || r.category === cat) && (!state || r.state === state)
      && (!onlyIssues || (onlyIssues === 'stale' ? r.stale > 0 : onlyIssues === 'mismatch' ? r.issues.some((x) => /描述和图不一致|待复核/.test(x)) : r.issues.length > 0))
      && (!kw || r.name.includes(kw) || r.description.includes(kw)));
  }, [data, ep, cat, state, onlyIssues, q]);

  const counts = useMemo(() => {
    const all = (data && data.rows) || [];
    return { stale: all.filter((r) => r.stale > 0).length, mismatch: all.filter((r) => r.issues.some((x) => /描述和图不一致/.test(x))).length, issues: all.filter((r) => r.issues.length).length };
  }, [data]);

  if (loading && !data) return <div className="p-6"><Spinner /></div>;
  const chapters = (data && data.chapters) || [];
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="资产管理" title="资产表" badge={data ? <Badge tone="accent">{data.rows.length} 个资产</Badge> : null}
        description="全剧资产一张表：每个资产出现在第几集哪几镜、什么状态、改过几版；资产改了，提示词写在改动之前的镜会标「待更新」。集数一期由分镜绑定推出。"
        actions={<div className="flex gap-2">
          <Button onClick={startCheck} disabled={!!(data && data.check_running)}><ScanEye size={14} />{data && data.check_running ? '核对中 ' + data.check_running.done + '/' + data.check_running.total : '核对描述和主图'}</Button>
          <Button onClick={load}><RefreshCw size={14} />刷新</Button>
        </div>} />
      <div className="flex flex-wrap items-center gap-2">
        <Select size="sm" className="w-32" value={ep} onChange={setEp} placeholder="全部集" items={[{ value: '', label: '全部集' }, ...chapters.map((c) => ({ value: String(c), label: '第' + c + '集' }))]} />
        <Select size="sm" className="w-28" value={cat} onChange={setCat} placeholder="全部类型" items={[{ value: '', label: '全部类型' }, ...Object.entries(CAT).map(([k, v]) => ({ value: k, label: v }))]} />
        <Select size="sm" className="w-28" value={state} onChange={setState} placeholder="全部状态" items={[{ value: '', label: '全部状态' }, ...['定稿', '待审', '待出图', '缺图', '作废'].map((s) => ({ value: s, label: s }))]} />
        <Select size="sm" className="w-40" value={onlyIssues} onChange={setOnlyIssues} placeholder="全部" items={[{ value: '', label: '全部' }, { value: 'issues', label: '有问题（' + counts.issues + '）' }, { value: 'stale', label: '待更新（' + counts.stale + '）' }, { value: 'mismatch', label: '描述和图不一致（' + counts.mismatch + '）' }]} />
        <input className="h-8 rounded-md border border-[var(--line)] bg-transparent px-2 text-[13px]" placeholder="搜名字或描述" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="text-[12px] text-[var(--fg-3)]">显示 {rows.length} 个</span>
      </div>
      {!rows.length ? <EmptyState title="没有符合条件的资产" /> : (
        <div className="overflow-x-auto rounded-lg border border-[var(--line)]">
          <table className="w-full text-[13px]">
            <thead className="bg-white/[0.03] text-left text-[var(--fg-3)]">
              <tr><th className="p-2">主图</th><th className="p-2">名称</th><th className="p-2">类型</th><th className="p-2">状态</th><th className="p-2">出场集</th><th className="p-2">镜数</th><th className="p-2">版本</th><th className="p-2">问题</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="cursor-pointer border-t border-[var(--line)] hover:bg-white/[0.03]" onClick={() => setOpen(r)}>
                  <td className="p-2">{r.image_path ? <img src={fileUrl(projectId, r.image_path)} alt="" className="h-12 w-12 rounded object-cover" loading="lazy" /> : <div className="h-12 w-12 rounded bg-white/[0.05]" />}</td>
                  <td className="p-2"><div className="font-medium">{r.name}</div>{r.parent_name ? <div className="text-[11px] text-[var(--fg-3)]">属于 {r.parent_name}</div> : null}</td>
                  <td className="p-2">{CAT[r.category] || r.category}</td>
                  <td className="p-2"><Badge tone={STATE_TONE[r.state] || 'neutral'}>{r.state}</Badge></td>
                  <td className="p-2">{r.chapters.length ? r.chapters.map((c) => '第' + c + '集').join('、') : '—'}</td>
                  <td className="p-2">{r.shots.length}</td>
                  <td className="p-2 text-[12px] text-[var(--fg-3)]">{r.version.changes} 次改动{r.version.last_at ? '，' + fmtTime(r.version.last_at) : ''}</td>
                  <td className="p-2">{r.issues.length ? <span className="inline-flex items-center gap-1 text-[var(--danger)]"><AlertTriangle size={13} />{r.issues.length}</span> : <span className="text-[var(--fg-3)]">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open ? <AssetDetail projectId={projectId} row={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function AssetDetail({ projectId, row, onClose }) {
  const byCh = useMemo(() => {
    const m = new Map();
    for (const s of row.shots) { const k = s.chapter || '未分章'; if (!m.has(k)) m.set(k, []); m.get(k).push(s); }
    return [...m.entries()];
  }, [row]);
  const dc = row.desc_check;
  const toast = useToast();
  const [impact, setImpact] = useState(null);
  const [busy, setBusy] = useState(false);
  const loadImpact = () => { setBusy(true); api.get('/api/projects/' + projectId + '/asset-table/impact?asset_id=' + row.id).then(setImpact).catch((e) => toast.error(e.message)).finally(() => setBusy(false)); };
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={onClose}>
      <div className="h-full w-[560px] max-w-full overflow-y-auto bg-[var(--bg)] p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div><h3 className="m-0 text-[18px] font-semibold">{row.name}</h3><div className="mt-1 flex gap-2"><Badge tone={STATE_TONE[row.state] || 'neutral'}>{row.state}</Badge><Badge>{CAT[row.category] || row.category}</Badge>{row.parent_name ? <Badge>属于 {row.parent_name}</Badge> : null}</div></div>
          <Button onClick={onClose}>关闭</Button>
        </div>
        {row.image_path ? <img src={fileUrl(projectId, row.image_path)} alt="" className="mt-4 w-full rounded-lg" /> : <div className="mt-4 rounded-lg bg-white/[0.05] p-6 text-center text-[var(--fg-3)]">没有主图</div>}
        {row.issues.length ? <div className="mt-4 space-y-1 rounded-lg border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] p-3">{row.issues.map((x, i) => <div key={i} className="flex gap-2 text-[13px] text-[var(--danger)]"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{x}</div>)}</div> : null}
        <div className="mt-4"><Button onClick={loadImpact} loading={busy}>影响报告（改描述、换主图前先看）</Button></div>
        {impact ? (
          <div className="mt-2 rounded-lg border border-[var(--line)] p-3 text-[13px]">
            <div className="font-medium">改这个资产会影响：{impact.totals.chapters} 集 {impact.totals.shots} 镜；已写提示词 {impact.totals.with_prompt} 镜，已出片 {impact.totals.with_video} 镜{impact.totals.delivered_eps.length ? '，已交付第 ' + impact.totals.delivered_eps.join('、') + ' 集（改了要重制并覆盖交付）' : '，没有已交付的集'}</div>
            {impact.chapters.map((c) => (
              <div key={c.chapter} className="mt-1"><span className="text-[var(--fg-3)]">{c.chapter}{c.delivered ? '（已交付）' : ''}：</span>{c.shots.map((s) => <span key={s.shot_id} className="mr-2">第{s.idx}镜{s.video ? '·已出片' : s.prompt ? '·有提示词' : ''}</span>)}</div>
            ))}
          </div>
        ) : null}
        <h4 className="mb-1 mt-4 text-[13px] text-[var(--fg-3)]">描述</h4>
        <p className="m-0 whitespace-pre-wrap text-[13px]">{row.description || '（空）'}</p>
        <h4 className="mb-1 mt-4 text-[13px] text-[var(--fg-3)]">描述和主图核对</h4>
        <p className="m-0 text-[13px]">{!dc ? '还没核对' : dc.ok ? '一致（' + fmtTime(dc.at) + '）' : '不一致（' + fmtTime(dc.at) + '）：' + (dc.diffs || []).map((d) => d.key + '：描述「' + d.desc + '」，图「' + d.image + '」').join('；')}</p>
        <h4 className="mb-1 mt-4 text-[13px] text-[var(--fg-3)]">版本</h4>
        <p className="m-0 text-[13px]">共 {row.version.changes} 次改动；描述最后改于 {row.version.desc_at ? fmtTime(row.version.desc_at) : '—'}，主图最后改于 {row.version.image_at ? fmtTime(row.version.image_at) : '—'}</p>
        <h4 className="mb-1 mt-4 text-[13px] text-[var(--fg-3)]">被引用清单（{row.shots.length} 镜，红色＝待更新）</h4>
        {!byCh.length ? <p className="m-0 text-[13px] text-[var(--fg-3)]">没有分镜用到</p> : byCh.map(([ch, list]) => (
          <div key={ch} className="mb-1 text-[13px]"><span className="text-[var(--fg-3)]">{ch}：</span>{list.map((s) => <span key={s.shot_id} className={'mr-2 ' + (s.stale ? 'text-[var(--danger)]' : '')}>第{s.idx}镜{s.stale ? '（待更新）' : ''}</span>)}</div>
        ))}
      </div>
    </div>
  );
}
