// 素材库重做（总导 12-05 批线框，设计稿第六节；Andy：「这个就要重新设计了，对应我们之前的资产系统」）。
// 三个视图：总表（对应旧 assets.csv）、按集（对应旧 ch 表）、待办；点任一资产打开右侧详情抽屉。
// 一期：出场集由分镜绑定推出；核实度、状态轨迹、戏份说明、版本历史、发起变更先留占位，后续几期往里填。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { api } from '../lib/api.js';
import { fileUrl, fmtTime } from '../lib/format.js';
import { Badge, Button, EmptyState, Select, Spinner } from '../components/ui.jsx';
import { useToast } from '../components/toast.jsx';
import LongText from '../components/LongText.jsx';

export const CAT = { character: '人物', costume: '服装', age: '年龄变体', scene: '场景', prop: '道具', voice: '音色', music: '音乐', video: '视频', other: '其它' };
const STATE_TONE = { 定稿: 'success', 待审: 'info', 待出图: 'neutral', 缺图: 'danger', 作废: 'neutral' };
const CAT_ORDER = ['character', 'scene', 'prop', 'costume', 'age', 'voice', 'other', 'music', 'video'];
const catRank = (c) => { const i = CAT_ORDER.indexOf(c); return i < 0 ? 99 : i; };

/** 1,2,3,5,7,8 → 1–3,5,7–8 */
export function epRanges(list) {
  const a = [...new Set(list || [])].sort((x, y) => x - y); const out = [];
  for (let i = 0; i < a.length; i++) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; out.push(j > i ? a[i] + '–' + a[j] : String(a[i])); i = j; }
  return out.join(',');
}

/** 资产表数据（一个项目一份，三个视图共用）。 */
export function useAssetTable(projectId) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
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
  return { data, loading, load, startCheck };
}

export function todoCounts(rows) {
  const r = rows || [];
  return { miss: r.filter((x) => x.state === '缺图').length, review: r.filter((x) => x.state === '待审').length,
    mismatch: r.filter((x) => x.issues.some((i) => /描述和图不一致|待复核/.test(i))).length, stale: r.reduce((n, x) => n + x.stale, 0) };
}

function Thumb({ projectId, path, size = 'h-10 w-10' }) {
  return path ? <img src={fileUrl(projectId, path)} alt="" className={size + ' rounded object-cover'} loading="lazy" /> : <div className={size + ' rounded bg-white/[0.05]'} />;
}

/* ───────────── 总表 ───────────── */
export function AssetTotalView({ projectId, table, onOpen }) {
  const { data, loading, load } = table;
  const [ep, setEp] = useState(''); const [cat, setCat] = useState(''); const [state, setState] = useState(''); const [issue, setIssue] = useState(''); const [q, setQ] = useState('');
  const [open, setOpen] = useState(() => new Set());
  const rows = (data && data.rows) || [];
  const kids = useMemo(() => { const m = new Map(); for (const r of rows) if (r.parent_id) { if (!m.has(r.parent_id)) m.set(r.parent_id, []); m.get(r.parent_id).push(r); } return m; }, [rows]);
  const match = (r) => (!ep || r.chapters.includes(Number(ep))) && (!cat || r.category === cat) && (!state || r.state === state)
    && (!issue || (issue === 'stale' ? r.stale > 0 : issue === 'mismatch' ? r.issues.some((x) => /描述和图不一致|待复核/.test(x)) : r.issues.length > 0))
    && (!q.trim() || [r.name, r.description, ...(r.aliases || [])].some((t) => String(t || '').includes(q.trim())));
  // 母资产一行，变体折叠在下面；筛选命中变体时连带显示母资产
  const tops = rows.filter((r) => !r.parent_id || !rows.some((x) => x.id === r.parent_id));
  const shown = tops.filter((r) => match(r) || (kids.get(r.id) || []).some(match))
    .sort((a, b) => catRank(a.category) - catRank(b.category) || (b.chapters.length - a.chapters.length));
  if (loading && !data) return <div className="p-6"><Spinner /></div>;
  const toggle = (id) => setOpen((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const Row = ({ r, child }) => (
    <tr className="cursor-pointer border-t border-[var(--line)] hover:bg-white/[0.03]" onClick={() => onOpen(r)}>
      <td className="p-2" onClick={(e) => { if (!child && (kids.get(r.id) || []).length) { e.stopPropagation(); toggle(r.id); } }}>
        {!child && (kids.get(r.id) || []).length ? (open.has(r.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : null}
      </td>
      <td className="p-2"><Thumb projectId={projectId} path={r.image_path} /></td>
      <td className={'p-2 !whitespace-normal min-w-[220px] ' + (child ? 'pl-6' : '')}><div className="font-medium">{child ? '└ ' : ''}{r.name}</div>{r.aliases && r.aliases.length ? <div className="text-[11px] text-[var(--fg-3)]">别名：{r.aliases.join('、')}</div> : null}</td>
      <td className="p-2">{CAT[r.category] || r.category}</td>
      <td className="p-2 whitespace-nowrap">{r.chapters.length ? epRanges(r.chapters) : '—'}</td>
      <td className="p-2 text-[var(--fg-4)]" title="三期：原著检索核实">—</td>
      <td className="p-2"><Badge tone={STATE_TONE[r.state] || 'neutral'}>{r.state}</Badge></td>
      <td className="p-2">{r.state === '缺图' ? <span className="text-[var(--danger)]">缺</span> : '—'}</td>
      <td className="p-2 text-[var(--fg-4)]" title="三期：状态轨迹">{(kids.get(r.id) || []).filter((k) => k.category === 'costume' || k.category === 'age').length + 1}</td>
      <td className="p-2 text-[12px] text-[var(--fg-3)]">{r.version.changes} 次</td>
      <td className="p-2">{r.issues.length ? <span className="inline-flex items-center gap-1 text-[var(--danger)]" title={r.issues.join('\n')}><AlertTriangle size={13} />{r.issues.length}</span> : <span className="text-[var(--fg-4)]">—</span>}</td>
    </tr>
  );
  const chapters = (data && data.chapters) || [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select size="sm" className="w-28" value={ep} onChange={setEp} placeholder="全部集" items={[{ value: '', label: '全部集' }, ...chapters.map((c) => ({ value: String(c), label: '第' + c + '集' }))]} />
        <Select size="sm" className="w-28" value={cat} onChange={setCat} placeholder="全部类型" items={[{ value: '', label: '全部类型' }, ...Object.entries(CAT).map(([k, v]) => ({ value: k, label: v }))]} />
        <Select size="sm" className="w-28" value={state} onChange={setState} placeholder="全部审核态" items={[{ value: '', label: '全部审核态' }, ...['定稿', '待审', '待出图', '缺图', '作废'].map((s) => ({ value: s, label: s }))]} />
        <Select size="sm" className="w-36" value={issue} onChange={setIssue} placeholder="问题" items={[{ value: '', label: '全部' }, { value: 'issues', label: '有问题' }, { value: 'stale', label: '待更新' }, { value: 'mismatch', label: '描述和图不一致' }]} />
        <input className="h-8 rounded-md border border-[var(--line)] bg-transparent px-2 text-[13px]" placeholder="搜名字、别名、描述" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="text-[12px] text-[var(--fg-3)]">{shown.length} 个</span>
        <Button size="sm" className="ml-auto" onClick={load}><RefreshCw size={13} />刷新</Button>
      </div>
      {!shown.length ? <EmptyState title="没有符合条件的资产" /> : (
        <div className="overflow-x-auto rounded-lg border border-[var(--line)]">
          <table className="w-full min-w-[980px] text-[13px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
            <thead className="bg-white/[0.03] text-left text-[var(--fg-3)]"><tr><th className="w-6" /><th className="p-2">主图</th><th className="p-2">名称 / 别名</th><th className="p-2">类型</th><th className="p-2">出场集</th><th className="p-2">核实</th><th className="p-2">审核</th><th className="p-2">缺图</th><th className="p-2">状态数</th><th className="p-2">版本</th><th className="p-2">问题</th></tr></thead>
            <tbody>
              {shown.map((r) => [<Row key={r.id} r={r} />, ...(open.has(r.id) ? (kids.get(r.id) || []).map((k) => <Row key={k.id} r={k} child />) : [])])}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ───────────── 按集 ───────────── */
export function AssetEpisodeView({ projectId, table, onOpen }) {
  const { data, loading } = table;
  const chapters = (data && data.chapters) || [];
  const [ep, setEp] = useState('');
  useEffect(() => { if (!ep && chapters.length) setEp(String(chapters[0])); }, [chapters.length]);
  if (loading && !data) return <div className="p-6"><Spinner /></div>;
  const rows = ((data && data.rows) || []).filter((r) => r.chapters.includes(Number(ep)));
  const groups = CAT_ORDER.map((c) => [c, rows.filter((r) => r.category === c)]).filter(([, l]) => l.length);
  const pending = { miss: rows.filter((r) => r.state === '缺图').length, review: rows.filter((r) => r.state === '待审').length, stale: rows.reduce((n, r) => n + r.shots.filter((s) => s.ch === Number(ep) && s.stale).length, 0) };
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Select size="sm" className="w-32" value={ep} onChange={setEp} items={chapters.map((c) => ({ value: String(c), label: '第' + c + '集' }))} />
        <span className="text-[12px] text-[var(--fg-3)]">本集 {rows.length} 个资产；待处理：缺图 {pending.miss} · 待审 {pending.review} · 待更新 {pending.stale} 镜</span>
      </div>
      {!rows.length ? <EmptyState title="这一集还没有分镜绑定的资产" /> : groups.map(([c, list]) => (
        <div key={c}>
          <h4 className="mb-2 mt-1 text-[13px] text-[var(--fg-3)]">{CAT[c]}</h4>
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(220px,1fr))]">
            {list.map((r) => (
              <div key={r.id} className="panel flex cursor-pointer gap-3 p-2 hover:bg-white/[0.03]" onClick={() => onOpen(r)}>
                <Thumb projectId={projectId} path={r.image_path} size="h-16 w-16" />
                <div className="min-w-0">
                  <div className="font-medium">{r.name}</div>
                  <div className="text-[11px] text-[var(--fg-3)]">本集状态：{r.category === 'costume' ? r.name : '基础'}（三期接状态轨迹）</div>
                  <div className="mt-1 flex gap-1"><Badge tone={STATE_TONE[r.state] || 'neutral'}>{r.state}</Badge>{r.issues.length ? <Badge tone="danger">{r.issues.length} 问题</Badge> : null}</div>
                  <div className="mt-1 line-clamp-2 text-[11px] text-[var(--fg-3)]">{r.description}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ───────────── 待办 ───────────── */
export function AssetTodoView({ table, onOpen, children }) {
  const { data } = table;
  const rows = (data && data.rows) || [];
  const List = ({ title, items, render }) => (
    <div className="panel p-3">
      <h4 className="m-0 mb-2 text-[13px] font-medium">{title}（{items.length}）</h4>
      {!items.length ? <div className="text-[12px] text-[var(--fg-4)]">没有</div> : items.slice(0, 60).map((r) => (
        <div key={r.id} className="cursor-pointer border-t border-[var(--line)] py-1.5 text-[13px] hover:bg-white/[0.03]" onClick={() => onOpen(r)}>{render(r)}</div>
      ))}
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        <List title="缺图（有镜用到却没图）" items={rows.filter((r) => r.state === '缺图')} render={(r) => r.name + '：' + r.shots.length + ' 镜用到'} />
        <List title="待审" items={rows.filter((r) => r.state === '待审')} render={(r) => r.name} />
        <List title="描述和主图不一致" items={rows.filter((r) => r.issues.some((x) => /描述和图不一致|待复核/.test(x)))} render={(r) => r.name + '：' + r.issues.filter((x) => /描述和图不一致|待复核/.test(x)).join('；')} />
        <List title="待更新的镜（提示词写在资产改动之前）" items={rows.filter((r) => r.stale > 0)} render={(r) => r.name + '：' + r.shots.filter((s) => s.stale).map((s) => '第' + s.ch + '集第' + s.idx + '镜').join('、')} />
      </div>
      {children /* 缺图单出图（原「资产出图（按缺图单）」表格），放在清单后面 */}
      <div className="panel p-3 text-[12px] text-[var(--fg-4)]">重制队列：二期上线（改资产后受影响的镜按章排队：重写提示词 → 重出片 → 核对选用 → 整章导出 → 终审 → 覆盖交付）</div>
    </div>
  );
}

/* ───────────── 详情抽屉 ───────────── */
export function AssetDrawer({ projectId, row, onClose, onEditCard }) {
  const toast = useToast();
  const [impact, setImpact] = useState(null); const [busy, setBusy] = useState(false);
  const byCh = useMemo(() => { const m = new Map(); for (const s of row.shots) { const k = s.chapter || '未分章'; if (!m.has(k)) m.set(k, []); m.get(k).push(s); } return [...m.entries()]; }, [row]);
  const dc = row.desc_check;
  const loadImpact = () => { setBusy(true); api.get('/api/projects/' + projectId + '/asset-table/impact?asset_id=' + row.id).then(setImpact).catch((e) => toast.error(e.message)).finally(() => setBusy(false)); };
  const H = ({ children }) => <h4 className="mb-1 mt-4 text-[13px] text-[var(--fg-3)]">{children}</h4>;
  const Todo = ({ children }) => <p className="m-0 text-[12px] text-[var(--fg-4)]">{children}</p>;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={onClose}>
      <div className="h-full w-[600px] max-w-full overflow-y-auto bg-[var(--bg)] p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="m-0 text-[18px] font-semibold">{row.name}</h3>
            <div className="mt-1 flex flex-wrap gap-2"><Badge tone={STATE_TONE[row.state] || 'neutral'}>{row.state}</Badge><Badge>{CAT[row.category] || row.category}</Badge>{row.parent_name ? <Badge>属于 {row.parent_name}</Badge> : null}{row.chapters.length ? <Badge>第 {epRanges(row.chapters)} 集</Badge> : null}</div>
            {row.aliases && row.aliases.length ? <div className="mt-1 text-[12px] text-[var(--fg-3)]">别名：{row.aliases.join('、')}</div> : null}
          </div>
          <div className="flex gap-2">{onEditCard ? <Button onClick={() => onEditCard(row)}>编辑 / 出图 / 音色</Button> : null}<Button onClick={onClose}>关闭</Button></div>
        </div>
        {row.image_path ? <img src={fileUrl(projectId, row.image_path)} alt="" className="mt-4 w-full rounded-lg" /> : <div className="mt-4 rounded-lg bg-white/[0.05] p-6 text-center text-[var(--fg-3)]">没有主图</div>}
        <Todo>整套视图（正、侧、背、表情）：三期</Todo>
        {row.issues.length ? <div className="mt-4 space-y-1 rounded-lg border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] p-3">{row.issues.map((x, i) => <div key={i} className="flex gap-2 text-[13px] text-[var(--danger)]"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{x}</div>)}</div> : null}
        <H>描述与属性</H>
        {row.description ? <LongText readOnly value={row.description} defaultMode="plain" /> : <p className="m-0 text-[13px]">（空）</p>}
        <H>描述和主图核对</H>
        <p className="m-0 text-[13px]">{!dc ? '还没核对' : dc.ok ? '一致（' + fmtTime(dc.at) + '）' : '不一致（' + fmtTime(dc.at) + '）：' + (dc.diffs || []).map((d) => d.key + '：描述「' + d.desc + '」，图「' + d.image + '」').join('；')}</p>
        <H>戏份说明</H><Todo>一页结论和原著引文：三期</Todo>
        <H>状态轨迹</H><Todo>每个状态从第几集到第几集、描述和图：三期</Todo>
        <H>被引用清单（{row.shots.length} 镜，红色＝待更新）</H>
        {!byCh.length ? <p className="m-0 text-[13px] text-[var(--fg-3)]">没有分镜用到</p> : byCh.map(([ch, list]) => (
          <div key={ch} className="mb-1 text-[13px]"><span className="text-[var(--fg-3)]">{ch}：</span>{list.map((s) => <span key={s.shot_id} className={'mr-2 ' + (s.stale ? 'text-[var(--danger)]' : '')}>第{s.idx}镜{s.stale ? '（待更新）' : ''}</span>)}</div>
        ))}
        <H>版本历史</H>
        <p className="m-0 text-[13px]">共 {row.version.changes} 次改动；描述最后改于 {row.version.desc_at ? fmtTime(row.version.desc_at) : '—'}，主图最后改于 {row.version.image_at ? fmtTime(row.version.image_at) : '—'}</p>
        <Todo>逐版查看、出片用的是哪一版：二期</Todo>
        <H>改动前先看影响</H>
        <div className="flex gap-2"><Button onClick={loadImpact} loading={busy}>影响报告</Button><Button disabled title="二期上线">发起变更 / 重制（二期）</Button></div>
        {impact ? (
          <div className="mt-2 rounded-lg border border-[var(--line)] p-3 text-[13px]">
            <div className="font-medium">改这个资产会影响：{impact.totals.chapters} 集 {impact.totals.shots} 镜；已写提示词 {impact.totals.with_prompt} 镜，已出片 {impact.totals.with_video} 镜{impact.totals.delivered_eps.length ? '，已交付第 ' + impact.totals.delivered_eps.join('、') + ' 集（改了要重制并覆盖交付）' : '，没有已交付的集'}</div>
            {impact.chapters.map((c) => (<div key={c.chapter} className="mt-1"><span className="text-[var(--fg-3)]">{c.chapter}{c.delivered ? '（已交付）' : ''}：</span>{c.shots.map((s) => <span key={s.shot_id} className="mr-2">第{s.idx}镜{s.video ? '·已出片' : s.prompt ? '·有提示词' : ''}</span>)}</div>))}
          </div>
        ) : null}
        <H>问题列表</H>
        {row.issues.length ? row.issues.map((x, i) => <div key={i} className="text-[13px]">· {x}</div>) : <p className="m-0 text-[13px] text-[var(--fg-3)]">没有</p>}
        <Todo>出片质检回写的问题：四期</Todo>
      </div>
    </div>
  );
}
