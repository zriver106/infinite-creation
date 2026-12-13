// 资产出图面板（Andy 11-26：「用 ic 工作流，以后用户在 ic 工作流点按钮他就会根据规则生产我们要的图片」）。
// 按缺图单出图（全部 / 勾选几行）、暂停；每行出图状态、轮次、审图结论（点开看逐件对照表和退回意见）；卡住、需人工显眼；资产分析存疑。
// 12-11：系统合成的屏幕字 UI 母版待审——看图、版式、母版字、哪些镜在用，批准（approve）或退回（reject_ui_master，可换版式重新合成）。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ImagePlay, Pause, RefreshCw } from 'lucide-react';
import { api } from '../lib/api.js';
import { fileUrl } from '../lib/format.js';
import { Badge, Button, Checkbox } from './ui.jsx';
import { Modal } from './overlays.jsx';
import { ImageLightbox } from './media.jsx';
import { useToast } from './toast.jsx';

const STATUS = {
  idle: ['未派', 'neutral'],
  queued: ['排队', 'info'],
  sent: ['出图中', 'accent'],
  unconfirmed: ['待对账（发送未确认）', 'danger'],
  stale_warn: ['核查中（10 分钟没回图）', 'danger'],
  stale: ['待对账（20 分钟没回图）', 'danger'],
  reviewing: ['待审', 'accent'],
  next_step: ['下一格排队', 'info'],
  parallel: ['B/C/D 并行出图', 'accent'],
  review_failed: ['审图没交结论', 'danger'],
  needs_human: ['需人工', 'danger'],
  return_queued: ['排队退回（重审没过）', 'info'],
  put_failed: ['参考图没传上（没派，稍后重试）', 'danger'],
  passed: ['已通过', 'success'],
  dropped: ['已关单（无镜引用）', 'info'],
};
const ALERT = new Set(['unconfirmed', 'stale_warn', 'stale', 'review_failed', 'needs_human', 'put_failed']);
const UI_KINDS = [['title', '字卡'], ['computer', '电脑屏幕'], ['app', '手机App页'], ['phone', '手机通知'], ['panel', '光幕'], ['paper', '纸面'], ['lock', '手机锁屏'], ['call', '手机来电'], ['list', '手机列表页'], ['memo', '手机备忘录'], ['sign', '招牌价目牌'], ['chat', '聊天对话'], ['chat_loc', '聊天·位置卡加消息'], ['location', '聊天·位置卡']];
const KIND = { scene: '场景', character: '人物', costume: '服装', prop: '道具', age: '年龄' };
const CHECK_LABEL = { same_space: '同一空间', style_vs_sample: '画风对比样张', ethnicity: '人种长相', base_image: '对照底图', count_orientation: '数量和朝向', no_text: '不带文字', color_temp: '色温一致', appearance_vs_desc: '人物外形逐项（年龄 / 体型 / 发型 / 衣服颜色）' };

function statusOf(r) {
  const [text, tone] = STATUS[r.status] || [r.status, 'neutral'];
  const extra = r.status === 'sent' && r.round > 1 ? '（退回 r' + r.round + '）' : '';
  return { text: text + extra, tone };
}

export default function AssetImagePanel({ projectId, canGenerate = true }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [sel, setSel] = useState(() => new Set());
  const [busy, setBusy] = useState('');
  const [detail, setDetail] = useState(null);
  const [onlyOpen, setOnlyOpen] = useState(false);

  const load = useCallback(() => api.get('/api/projects/' + projectId + '/asset-images').then(setData).catch(() => {}), [projectId]);
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);

  const rows = useMemo(() => (data?.rows || []).filter((r) => !onlyOpen || r.status !== 'passed'), [data, onlyOpen]);
  const alerts = (data?.rows || []).filter((r) => ALERT.has(r.status));

  async function post(body, msg) {
    setBusy(body.action);
    try { await api.post('/api/projects/' + projectId + '/asset-images', body); if (msg) toast.success(msg); await load(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(''); }
  }
  const startAll = () => post({ action: 'start', allow: [] }, '已开始：按缺图单出图（全部）');
  const startSel = () => post({ action: 'start', allow: [...sel] }, '已开始：只出选中的 ' + sel.size + ' 行（之后缺图单新建的槽照样自动派）');
  const pause = () => post({ action: 'pause' }, '已暂停派新单（在途的照常收图、审图）');
  const openDetail = async (r) => {
    try { setDetail({ row: r, ...(await api.get('/api/projects/' + projectId + '/asset-images/review?asset_id=' + r.asset_id)) }); }
    catch (e) { toast.error(e.message); }
  };
  // 人工指定 D（总导 11-26）：_MV 行的 D 直接取同地点某张已定稿 _MV 的 D 格
  const dSources = (r) => (data?.rows || []).filter((x) => x.asset_id !== r.asset_id && /_MV/.test(x.name) && x.location_id && x.location_id === r.location_id && x.has_image);
  const setD = async (r, from) => {
    if (!from) return;
    setBusy('set_d');
    const body = from.startsWith('v:') ? { action: 'set_d', asset_id: r.asset_id, from_version: from.slice(2) } : { action: 'set_d', asset_id: r.asset_id, from_asset_id: from };
    try { const x = await api.post('/api/projects/' + projectId + '/asset-images', body); toast.success(x.composed ? '已用指定的 D 拼板写回' : '已指定 D，等 A/B/C 审过后拼板'); await load(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(''); }
  };
  // 人工退回（缺口第 18 条）：每行、每格填退回意见，按原线程出 rN+1
  const [ret, setRet] = useState(null);
  const doReturn = async () => {
    if (!ret || !ret.note.trim()) return;
    setBusy('return');
    try { const x = await api.post('/api/projects/' + projectId + '/asset-images', { action: 'return', asset_id: ret.row.asset_id, note: ret.note, step: ret.step }); toast.success('已退回：' + (x.step !== 'main' ? x.step + ' 格 ' : '') + 'r' + x.round); setRet(null); await load(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(''); }
  };
  // 人工审过（缺口第 21 条）：停住的这一格人工判过，写一句理由，接着往下走
  const [apv, setApv] = useState(null);
  const doApprove = async () => {
    if (!apv || !apv.reason.trim()) return;
    setBusy('approve');
    try { const x = await api.post('/api/projects/' + projectId + '/asset-images', { action: 'approve', asset_id: apv.row.asset_id, reason: apv.reason }); toast.success(x.next === 'next_step' ? '已人工审过，排下一格' : x.next === 'compose_review' ? '已人工审过，拼板核对中' : '已人工审过并写回'); setApv(null); await load(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(''); }
  };
  // 重审（总导 11-26）：用现在的审图 Agent 和必核项重审已写回的图；单行 / 选中的 / 手工线导入的全部 / 已写回的全部；不过时标需人工或按原线程退回
  const [rr, setRr] = useState(null);
  const written = (data?.rows || []).filter((x) => x.has_image);
  const doRereview = async () => {
    if (!rr) return;
    const body = { action: 'rereview', on_fail: rr.ret ? 'return' : 'needs_human' };
    if (rr.ids) body.asset_ids = rr.ids; else if (rr.scope === 'sel') body.asset_ids = [...sel]; else body.scope = rr.scope;
    setBusy('rereview');
    try { const x = await api.post('/api/projects/' + projectId + '/asset-images', body); toast.success('已进重审 ' + x.queued.length + ' 张' + (x.skipped.length ? '，跳过 ' + x.skipped.length + ' 张（' + x.skipped.slice(0, 3).map((k) => k.name + '：' + k.why).join('；') + '）' : '')); setRr(null); await load(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(''); }
  };
  // 撤回在途的单（缺口第 13 条）：原线程补发「作废上一条」，它交回来的图不收
  const [cxl, setCxl] = useState(null);
  const doCancel = async () => {
    if (!cxl || !cxl.reason.trim()) return;
    setBusy('cancel');
    try { const x = await api.post('/api/projects/' + projectId + '/asset-images', { action: 'cancel', asset_id: cxl.row.asset_id, reason: cxl.reason }); toast.success(x.notified === false ? '已撤回，但作废通知发送未确认，去线程里核一下' : '已撤回'); setCxl(null); await load(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(''); }
  };
  // 待审的合成 UI 母版（12-11）：批准走 approve；退回作废这张、用它的镜停在缺图，选了版式就按新版式重新合成一张（待审）
  const [uiPreview, setUiPreview] = useState(null);
  const [uiApv, setUiApv] = useState(null);
  const [uiRej, setUiRej] = useState(null);
  const doUiApprove = async () => {
    if (!uiApv || !uiApv.reason.trim()) return;
    setBusy('ui_approve');
    try { await api.post('/api/projects/' + projectId + '/asset-images', { action: 'approve', asset_id: uiApv.m.asset_id, reason: uiApv.reason }); toast.success('已审：「' + uiApv.m.name + '」定稿，用到的镜可以出片'); setUiApv(null); await load(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(''); }
  };
  const doUiReject = async () => {
    if (!uiRej || !uiRej.reason.trim()) return;
    setBusy('ui_reject');
    try {
      const x = await api.post('/api/projects/' + projectId + '/asset-images', { action: 'reject_ui_master', asset_id: uiRej.m.asset_id, reason: uiRej.reason, kind: uiRej.kind });
      toast.success('已退回：' + x.shots.length + ' 镜解绑' + (x.redo_kind ? '，按新版式重新合成 ' + new Set(x.recomposed.map((r) => r.asset_id)).size + ' 张（待审）' : '，停在缺图') + (x.errors.length ? '；' + x.errors.length + ' 镜没合成：' + x.errors[0].error : ''));
      setUiRej(null); await load();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(''); }
  };
  const shotsText = (m) => m.shots.length ? m.shots.slice(0, 8).map((s) => (s.chapter || '') + ' 镜' + s.idx).join('、') + (m.shots.length > 8 ? ' 等 ' + m.shots.length + ' 镜' : '') : '没有镜在用';
  const toggle = (id, v) => setSel((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n; });

  if (!data) return null;
  const h3 = (data.h3_threads || []).length > 0;   // 本机 H3-Image 线程（总导 11-28：默认出图，am 备用）
  const noThreads = !h3 && !(data.threads_config || []).length;
  return (
    <section className="panel flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="m-0 text-[13px] font-medium text-[var(--fg)]">{h3 ? '资产出图（按缺图单派本机 H3-Image 出图' + (data.am_also ? '，am 一起派' : '，am 备用') + '；IC 审图入库）' : '资产出图（按缺图单派 am、IC 审图入库）'}</h2>
        <Badge tone={data.running ? 'accent' : 'neutral'} dot={data.running}>{data.running ? '运行中' : '已暂停'}</Badge>
        {alerts.length ? <Badge tone="danger"><AlertTriangle size={11} /> {alerts.length} 行要人看</Badge> : null}
        {(data.ui_masters || []).length ? <Badge tone="info">待审 UI 母版 {data.ui_masters.length} 张</Badge> : null}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Checkbox checked={onlyOpen} onChange={setOnlyOpen} label="只看没通过的" />
          <Button variant="ghost" size="sm" onClick={load}><RefreshCw size={12} /></Button>
          {canGenerate ? (
            <>
              <Button variant="secondary" size="sm" disabled={!sel.size || noThreads || !!busy} loading={busy === 'start' && sel.size > 0} onClick={startSel}><ImagePlay size={12} /> 出选中的 {sel.size} 行</Button>
              <Button variant="primary" size="sm" disabled={noThreads || !!busy} loading={busy === 'start' && !sel.size} onClick={startAll}><ImagePlay size={12} /> 按缺图单出图（全部）</Button>
              <Button variant="secondary" size="sm" disabled={!data.running || !!busy} loading={busy === 'pause'} onClick={pause}><Pause size={12} /> 暂停</Button>
              <Button variant="secondary" size="sm" disabled={!written.length || !!busy} onClick={() => setRr({ ids: null, scope: sel.size ? 'sel' : 'imported', ret: false })}><RefreshCw size={12} /> 重审…</Button>
            </>
          ) : null}
        </div>
      </div>
      {noThreads ? <p className="m-0 text-[11.5px] text-[var(--danger)]">没有可用的出图线程：本机 H3 线程被关了（系统配置 assetImage.h3=false），也没设 am 线程；到「项目设置 → 图片参数 → am 线程」里填好再出图。</p> : null}

      <div className="max-h-[360px] overflow-auto rounded border border-[var(--line)]">
        <table className="w-full min-w-[760px] table-fixed text-[11.5px]">
          {/* 固定列宽（Andy 11-28「布局很乱」）：以前自动列宽，长的退回意见把「状态」列挤成一字一行、整行几百像素高；窄屏横向滚动，不再压扁列 */}
          <colgroup><col className="w-8" /><col /><col className="w-11" /><col className="w-[200px]" /><col className="w-[78px]" /><col className="w-[96px]" /><col className="w-[52px]" /><col className="w-[112px]" /></colgroup>
          <thead className="sticky top-0 bg-[var(--bg-2,#111)] text-[var(--fg-3)]">
            <tr><th className="w-8 p-1.5" /><th className="p-1.5 text-left">资产</th><th className="p-1.5 text-left">类别</th><th className="p-1.5 text-left">状态</th><th className="whitespace-nowrap p-1.5 text-left">格 / 轮</th><th className="p-1.5 text-left">D 格</th><th className="p-1.5 text-left">审图结论</th><th className="p-1.5 text-left">人工</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const st = statusOf(r);
              return (
                <tr key={r.asset_id} className={'border-t border-[var(--line)] ' + (ALERT.has(r.status) ? 'bg-[color-mix(in_srgb,var(--danger)_8%,transparent)]' : '')}>
                  <td className="p-1.5"><Checkbox checked={sel.has(r.asset_id)} onChange={(v) => toggle(r.asset_id, v)} /></td>
                  <td className="break-words p-1.5 align-top text-[var(--fg)]" title={r.note || ''}>{r.name}{r.base_ref ? <span className="ml-1 text-[var(--fg-4)]">（底图 {r.base_ref.name || ''}）</span> : null}</td>
                  <td className="p-1.5 align-top text-[var(--fg-3)]">{KIND[r.kind] || r.kind}</td>
                  <td className="p-1.5 align-top"><Badge tone={st.tone} dot={r.status === 'sent' || r.status === 'reviewing'}>{st.text}</Badge>{r.note && ALERT.has(r.status) ? <button type="button" className="mt-0.5 block w-full cursor-pointer border-0 bg-transparent p-0 text-left text-[10.5px] leading-snug text-[var(--danger)]" title={r.note + '\n（点开看全文和审图记录）'} onClick={() => openDetail(r)}><span className="line-clamp-2">{r.note}</span></button> : null}</td>
                  <td className="break-words p-1.5 align-top text-[var(--fg-3)]">{r.step && r.step !== 'main' ? r.step + ' 格 · ' : ''}{r.round ? 'r' + r.round : ''}</td>
                  <td className="p-1.5 align-top">{/_MV/.test(r.name) && !r.child && canGenerate && (dSources(r).length || (r.versions || []).length) ? (
                    <select className="w-full rounded border border-[var(--line)] bg-transparent p-0.5 text-[11px]" value="" disabled={!!busy} onChange={(e) => setD(r, e.target.value)}>
                      <option value="">人工指定 D…</option>
                      {dSources(r).map((x) => <option key={x.asset_id} value={x.asset_id}>取「{x.name}」的 D</option>)}
                      {(r.versions || []).map((v, i) => <option key={v} value={'v:' + v}>取本张{i === 0 ? '当前图' : '旧版 ' + i}的 D</option>)}
                    </select>
                  ) : <span className="text-[var(--fg-4)]">—</span>}</td>
                  <td className="p-1.5 align-top">{r.last_verdict || r.round ? <Button variant="ghost" size="sm" onClick={() => openDetail(r)}>{r.last_verdict === 'pass' ? '审过' : r.last_verdict === 'return' ? '退回' : '看记录'}</Button> : <span className="text-[var(--fg-4)]">—</span>}</td>
                  <td className="p-1.5 align-top"><div className="flex flex-wrap gap-1">{canGenerate && ['needs_human', 'review_failed', 'stale'].includes(r.status) ? <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setApv({ row: r, reason: '' })}>人工审过</Button> : null}{canGenerate && ['sent', 'unconfirmed', 'stale_warn', 'stale', 'return_queued'].includes(r.status) ? <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setCxl({ row: r, reason: '' })}>撤回</Button> : null}{canGenerate && !r.child && r.has_image && !['sent', 'reviewing', 'next_step', 'return_queued', 'unconfirmed', 'stale_warn'].includes(r.status) ? <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setRr({ ids: [r.asset_id], name: r.name, ret: false })}>重审</Button> : null}{canGenerate ? <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setRet({ row: r, note: '', step: r.child ? r.step : '' })}>人工退回</Button> : null}{canGenerate && !r.child && ['needs_human', 'review_failed', 'stale'].includes(r.status) ? <Button variant="ghost" size="sm" disabled={!!busy} title="没有现役镜在用这张图时关掉这一行（有镜在用会列出镜号）" onClick={() => { const v = window.prompt('关单原因（没有现役镜在用才能关）', '没有现役镜引用'); if (v) post({ action: 'drop_unused', asset_id: r.asset_id, reason: v }, '已关单：' + r.name); }}>关单</Button> : null}</div></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {(data.ui_masters || []).length ? (
        <div className="flex flex-col gap-2 rounded border border-[var(--line)] p-2">
          <span className="text-[11.5px] font-medium text-[var(--fg-2)]">待审 UI 母版（系统合成，{data.ui_masters.length} 张）：审过才出片；退回后用它的镜停在缺图，可换版式重新合成</span>
          {data.ui_masters.map((m) => (
            <div key={m.asset_id} className="flex gap-3 border-t border-[var(--line)] pt-2 first:border-t-0 first:pt-0">
              <button type="button" className="h-[90px] w-[160px] shrink-0 cursor-zoom-in overflow-hidden rounded border border-[var(--line)] bg-[repeating-conic-gradient(#2a2a2a_0_25%,#1c1c1c_0_50%)] bg-[length:16px_16px] p-0" title="点开看大图" onClick={() => setUiPreview(m)}>
                <img src={fileUrl(projectId, m.image_path)} alt={m.name} loading="lazy" className="h-full w-full object-contain" />
              </button>
              <div className="flex min-w-0 flex-1 flex-col gap-1 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-1.5"><span className="break-words text-[var(--fg)]">{m.name}</span><Badge tone="info">{m.kind_label || m.kind}</Badge>{m.work_status && m.work_status !== 'needs_human' ? <Badge>{(STATUS[m.work_status] || [m.work_status])[0]}</Badge> : null}</div>
                <div className="text-[var(--fg-2)]">母版字：{(m.lines || []).length ? m.lines.map((l, i) => <span key={i} className="mr-1.5 rounded bg-white/[0.05] px-1">{l}</span>) : <span className="text-[var(--fg-4)]">—</span>}</div>
                <div className="text-[var(--fg-3)]">在用：{shotsText(m)}</div>
                {m.auto_review && !m.auto_review.ok ? <div className="text-[var(--danger)]">自动审没过：{(m.auto_review.problems || []).join('；')}</div> : null}
              </div>
              {canGenerate ? (
                <div className="flex shrink-0 flex-col gap-1">
                  <Button variant="primary" size="sm" disabled={!m.can_approve || !!busy} title={m.can_approve ? '' : '出图工作台里没有这张的待审记录（或正在审），批准不了'} onClick={() => setUiApv({ m, reason: '看过，屏幕字和版式对' })}>审过</Button>
                  <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => setUiRej({ m, reason: '', kind: '' })}>退回</Button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <ImageLightbox open={!!uiPreview} onOpenChange={(o) => !o && setUiPreview(null)} src={uiPreview ? fileUrl(projectId, uiPreview.image_path) : null} title={uiPreview?.name} subtitle={uiPreview ? uiPreview.kind_label : null} />

      <Modal open={!!uiApv} onOpenChange={(o) => !o && setUiApv(null)} title={uiApv ? '审过 UI 母版：' + uiApv.m.name : ''} footer={<><Button variant="ghost" size="md" onClick={() => setUiApv(null)}>取消</Button><Button variant="primary" size="md" disabled={!uiApv || !uiApv.reason.trim() || !!busy} loading={busy === 'ui_approve'} onClick={doUiApprove}>审过，写回定稿</Button></>}>
        {uiApv ? <div className="flex flex-col gap-2 text-[12px]"><p className="m-0 text-[var(--fg-3)]">审过后这张定稿，{shotsText(uiApv.m)} 下次出片就用它。</p><textarea className="min-h-[70px] w-full rounded border border-[var(--line)] bg-transparent p-2" placeholder="理由（记成人工审核记录）" value={uiApv.reason} onChange={(e) => setUiApv((x) => ({ ...x, reason: e.target.value }))} /></div> : null}
      </Modal>

      <Modal open={!!uiRej} onOpenChange={(o) => !o && setUiRej(null)} title={uiRej ? '退回 UI 母版：' + uiRej.m.name : ''} footer={<><Button variant="ghost" size="md" onClick={() => setUiRej(null)}>取消</Button><Button variant="primary" size="md" disabled={!uiRej || !uiRej.reason.trim() || !!busy} loading={busy === 'ui_reject'} onClick={doUiReject}>{uiRej && uiRej.kind ? '退回，按新版式重新合成' : '退回，停在缺图'}</Button></>}>
        {uiRej ? (
          <div className="flex flex-col gap-2 text-[12px]">
            <p className="m-0 text-[var(--fg-3)]">这张作废，{shotsText(uiRej.m)} 解绑、停在缺图不出片。同字同版式不会再自动合成；换个版式就马上重新合成一张，仍要在这里审过。</p>
            <label className="flex items-center gap-2">重新合成
              <select className="rounded border border-[var(--line)] bg-transparent p-1" value={uiRej.kind} onChange={(e) => setUiRej((x) => ({ ...x, kind: e.target.value }))}>
                <option value="">不重新合成（等上传母版绑上）</option>
                {UI_KINDS.filter(([k]) => k !== uiRej.m.kind).map(([k, l]) => <option key={k} value={k}>换成{l}版式</option>)}
              </select>
            </label>
            <textarea className="min-h-[80px] rounded border border-[var(--line)] bg-transparent p-2" placeholder="退回原因（必填），例：余额要在卡片正中、字太小" value={uiRej.reason} onChange={(e) => setUiRej((x) => ({ ...x, reason: e.target.value }))} />
          </div>
        ) : null}
      </Modal>

      {(data.doubts || []).length ? (
        <div className="flex flex-col gap-1 rounded border border-[var(--line)] p-2">
          <span className="text-[11px] font-medium text-[var(--fg-2)]">资产分析存疑（{data.doubts.length} 条，要拍板的）</span>
          {data.doubts.map((d, i) => (
            <div key={i} className="text-[11px] text-[var(--fg-3)]">· {d.question || JSON.stringify(d)}{d.options ? '（可选：' + [].concat(d.options).join(' / ') + '）' : ''}{d.lean || d.tendency ? '；倾向：' + (d.lean || d.tendency) : ''}</div>
          ))}
        </div>
      ) : null}

      <Modal open={!!cxl} onOpenChange={(o) => !o && setCxl(null)} title={cxl ? '撤回在途的单：' + cxl.row.name + (cxl.row.step && cxl.row.step !== 'main' ? '（' + cxl.row.step + ' 格 r' + cxl.row.round + '）' : '') : ''} footer={<><Button variant="ghost" size="md" onClick={() => setCxl(null)}>取消</Button><Button variant="primary" size="md" disabled={!cxl || !cxl.reason.trim() || !!busy} loading={busy === 'cancel'} onClick={doCancel}>撤回，原线程发作废</Button></>}>
        {cxl ? <div className="flex flex-col gap-2 text-[12px]"><p className="m-0 text-[var(--fg-3)]">在原线程补发一条「作废上一条」，这一单交回来的图不收；人工退回的撤回后恢复退回前已审过的格。这一行标「需人工」，再按正确的格重新退回或审过。</p><textarea className="min-h-[80px] w-full rounded border border-[var(--line)] bg-transparent p-2" placeholder="撤回原因，例：退错格了，意见是改 A 却选了 D" value={cxl.reason} onChange={(e) => setCxl((x) => ({ ...x, reason: e.target.value }))} /></div> : null}
      </Modal>

      <Modal open={!!rr} onOpenChange={(o) => !o && setRr(null)} title={rr ? (rr.ids ? '重审：' + rr.name : '批量重审已写回的图') : ''} footer={<><Button variant="ghost" size="md" onClick={() => setRr(null)}>取消</Button><Button variant="primary" size="md" disabled={!rr || !!busy || (rr.scope === 'sel' && !sel.size)} loading={busy === 'rereview'} onClick={doRereview}>开始重审</Button></>}>
        {rr ? (
          <div className="flex flex-col gap-2 text-[12px]">
            <p className="m-0 text-[var(--fg-3)]">用现在的审图 Agent 和必核项重审一遍已经写回的图（_MV 按 2×2 逐格核 D 和 A/B/C）。过了图不动。</p>
            {!rr.ids ? (
              <label className="flex items-center gap-2">范围
                <select className="rounded border border-[var(--line)] bg-transparent p-1" value={rr.scope} onChange={(e) => setRr((x) => ({ ...x, scope: e.target.value }))}>
                  <option value="imported">手工线导入的全部（{written.filter((x) => x.imported).length} 张）</option>
                  <option value="all">已写回的全部（{written.length} 张）</option>
                  <option value="sel" disabled={!sel.size}>选中的 {sel.size} 行</option>
                </select>
              </label>
            ) : null}
            <Checkbox checked={rr.ret} onChange={(v) => setRr((x) => ({ ...x, ret: v }))} label="不过时直接按原线程退回那一格（不勾：标「需人工」，图不动）" />
          </div>
        ) : null}
      </Modal>

      <Modal open={!!apv} onOpenChange={(o) => !o && setApv(null)} title={apv ? '人工审过：' + apv.row.name + (apv.row.step && apv.row.step !== 'main' ? '（' + apv.row.step + ' 格）' : '') : ''} footer={<><Button variant="ghost" size="md" onClick={() => setApv(null)}>取消</Button><Button variant="primary" size="md" disabled={!apv || !apv.reason.trim() || !!busy} loading={busy === 'approve'} onClick={doApprove}>判过，接着往下走</Button></>}>
        {apv ? <textarea className="min-h-[100px] w-full rounded border border-[var(--line)] bg-transparent p-2 text-[12px]" placeholder="理由（记成人工审核记录），例：审图误判，C 格和 A 是同一车厢，门在右侧" value={apv.reason} onChange={(e) => setApv((x) => ({ ...x, reason: e.target.value }))} /> : null}
      </Modal>

      <Modal open={!!ret} onOpenChange={(o) => !o && setRet(null)} title={ret ? '人工退回：' + ret.row.name : ''} footer={<><Button variant="ghost" size="md" onClick={() => setRet(null)}>取消</Button><Button variant="primary" size="md" disabled={!ret || !ret.note.trim() || (/_MV/.test(ret.row.name) && !ret.row.child && !ret.step) || !!busy} loading={busy === 'return'} onClick={doReturn}>退回，原线程出下一轮</Button></>}>
        {ret ? (
          <div className="flex flex-col gap-2 text-[12px]">
            {/_MV/.test(ret.row.name) && !ret.row.child ? (
              <label className="flex items-center gap-2">退哪一格
                <select className="rounded border border-[var(--line)] bg-transparent p-1" value={ret.step} onChange={(e) => setRet((x) => ({ ...x, step: e.target.value }))}>
                  <option value="" disabled>请选择（必选）</option>
                  {['A', 'B', 'C', 'D'].map((s) => <option key={s} value={s}>{s} 格</option>)}
                </select>
              </label>
            ) : null}
            <textarea className="min-h-[120px] rounded border border-[var(--line)] bg-transparent p-2" placeholder="退回意见：哪一处、照什么改（左右先写清机位朝向）" value={ret.note} onChange={(e) => setRet((x) => ({ ...x, note: e.target.value }))} />
          </div>
        ) : null}
      </Modal>

      <Modal open={!!detail} onOpenChange={(o) => !o && setDetail(null)} title={detail ? '审图记录：' + detail.row.name : ''} size="lg">
        {detail ? (
          <div className="flex flex-col gap-3 text-[12px]">
            {detail.item?.note ? <p className="m-0 text-[var(--danger)]">{detail.item.note}</p> : null}
            {(detail.reviews || []).length ? detail.reviews.map((rv, i) => (
              <div key={i} className="rounded border border-[var(--line)] p-2">
                <div className="mb-1 flex items-center gap-2">
                  <Badge tone={rv.verdict === 'pass' ? 'success' : 'danger'}>{rv.verdict === 'pass' ? '审过' : '退回'}</Badge>
                  <span className="text-[var(--fg-3)]">{rv.step !== 'main' ? rv.step + ' 格 · ' : ''}r{rv.round}</span>
                </div>
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                  {Object.entries(rv.checks || {}).map(([k, c]) => (
                    <li key={k} className={c.ok === false ? 'text-[var(--danger)]' : 'text-[var(--fg-2)]'}>{c.ok === true ? '✓' : c.ok === false ? '✗' : '—'} {CHECK_LABEL[k] || k}：{c.note}</li>
                  ))}
                </ul>
                {(rv.checklist || []).length ? (
                  <table className="mt-1.5 w-full text-[11px]">
                    <thead><tr className="text-[var(--fg-4)]"><th className="text-left">件</th><th className="text-left">应为</th><th className="text-left">图里</th><th /></tr></thead>
                    <tbody>{rv.checklist.map((c, j) => <tr key={j} className={c.ok ? '' : 'text-[var(--danger)]'}><td>{c.item}</td><td>{c.expected}</td><td>{c.seen}</td><td>{c.ok ? '✓' : '✗'}</td></tr>)}</tbody>
                  </table>
                ) : null}
                {rv.return_note ? <p className="m-0 mt-1.5 text-[var(--fg-2)]">退回意见：{rv.return_note}</p> : null}
              </div>
            )) : <p className="m-0 text-[var(--fg-3)]">还没有审图结论。</p>}
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
