import { useCallback, useEffect, useState } from 'react';
import clsx from 'clsx';
import { BookOpen, Clapperboard, FileText, GripVertical, Layers, MessageSquareWarning, Pencil, Play, Plus, SlidersHorizontal, Square, Wand2, X } from 'lucide-react';
import { api, uploadForm } from '../lib/api.js';
import { fileUrl } from '../lib/format.js';
import { Button, EmptyState, Field, Input, Progress, StatusPill, Textarea } from '../components/ui.jsx';
import { BusyOverlay, Modal } from '../components/overlays.jsx';
import PageHeader from '../components/PageHeader.jsx';
import ReferencePicker from '../components/ReferencePicker.jsx';
import ChapterOps from '../components/ChapterOps.jsx';
import { dupLines } from '../lib/duplicates.js';
import ScriptDialog from '../components/ScriptDialog.jsx';
import ReviewNotesDialog from '../components/ReviewNotesDialog.jsx';
import BatchFixDialog from '../components/BatchFixDialog.jsx';
import { useToast } from '../components/toast.jsx';

const GEN_LABEL = { empty: '无分镜', pending: '待生成', running: '生成中', done: '完成', failed: '失败' };

// 主按钮三种状态：全部完成（仍显示「生成」，提示去重新生成）/ 有进度或上次中断 → 「继续」/ 其余 → 从头「生成」
function runButtonState(c) {
  // 总导 12-07：「生成/继续」是整条流水线（缺什么补什么），和「只出片」分开写清楚
  if (c.genStatus === 'done') return { label: '全流程·生成', title: '本章已全部完成；只想重出视频用『生成操作』里的「只出片」' };
  if (c.shotCount > 0 || c.hasScript || c.doneCount > 0 || c.lastJobStatus === 'failed' || c.lastJobStatus === 'cancelled') {
    return { label: '全流程·继续', title: '整条流水线接着做：缺剧本写剧本、缺提示词写提示词、缺资产出资产、缺视频出片，最后合成；已有的剧本、提示词和视频都保留。只想出片用『生成操作』里的「只出片」' };
  }
  return { label: '全流程·生成', title: '整条流水线从头做本章：剧本 → 提示词 → 资产 → 出片 → 合成' };
}

export default function ChaptersPage({ projectId, chapters, onRefresh, running, runningChapter, runningChapters, readOnly = false, canEdit = true, canGenerate = true, features = {}, onRun, onStop, onGoLogs }) {
  const toast = useToast();
  const [order, setOrder] = useState(chapters);
  const [dragIndex, setDragIndex] = useState(null);
  const [overIndex, setOverIndex] = useState(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNovel, setEditNovel] = useState('');
  const [editDirty, setEditDirty] = useState(false);
  const [busy, setBusy] = useState(null);
  const [vision, setVision] = useState(false);
  const [refs, setRefs] = useState([]);
  const [savedRefs, setSavedRefs] = useState([]);
  const [operating, setOperating] = useState(null);
  const [scripting, setScripting] = useState(null);
  const [reviewing, setReviewing] = useState(null);
  const [batchOpen, setBatchOpen] = useState(false);
  // 每章没解决的审片意见数（含成片验收自动记的，12-12）：章节行按钮上标红
  const [openNotes, setOpenNotes] = useState({});
  const loadOpenNotes = useCallback(() => {
    api.get('/api/projects/' + projectId + '/review-notes').then((r) => { const m = {}; for (const n of (r && r.notes) || []) if (['open', 'qa_fail', 'blocked', 'waiting_master', 'waiting_prev'].includes(n.status)) m[n.chapter] = (m[n.chapter] || 0) + 1; setOpenNotes(m); }).catch(() => {});
  }, [projectId]);
  useEffect(() => { loadOpenNotes(); }, [loadOpenNotes]);
  const [submitting, setSubmitting] = useState(null);
  const [sbSubmitting, setSbSubmitting] = useState(null);
  const [pwSubmitting, setPwSubmitting] = useState(null);
  const [acSubmitting, setAcSubmitting] = useState(null);
  const [stopping, setStopping] = useState(false);
  const isChapterRunning = (title) =>
    runningChapters
      ? (typeof runningChapters.has === 'function' ? runningChapters.has(title) : runningChapters.includes(title))
      : runningChapter === title;
  const allChaptersRunning = chapters.length > 0 && chapters.every((c) => isChapterRunning(c.title));

  useEffect(() => setOrder(chapters), [chapters]);

  useEffect(() => {
    api.get('/api/config').then((c) => setVision(!!c?.llm?.vision)).catch(() => {});
  }, []);

  const loadRefs = useCallback(() => {
    api.get('/api/projects/' + projectId + '/references').then(setSavedRefs).catch((e) => toast.error(e.message));
  }, [projectId]);

  useEffect(() => loadRefs(), [loadRefs]);

  useEffect(() => {
    if (submitting && (running || runningChapter)) setSubmitting(null);
  }, [running, runningChapter, submitting]);

  useEffect(() => {
    if (stopping && !running) setStopping(false);
  }, [running, stopping]);

  const chapterRefs = editing ? savedRefs.filter((r) => r.chapter_id === editing.id) : [];

  function openCreate() {
    setCreating(true);
    setEditTitle('');
    setEditNovel('');
    setEditDirty(false);
    setRefs([]);
  }

  function openEdit(c) {
    setEditing(c);
    setEditTitle(c.title || '');
    setEditNovel(c.novel || '');
    setEditDirty(false);
    setRefs([]);
  }

  async function saveChapter() {
    const isNew = !!creating;
    if (!isNew && !editing) return;
    setBusy(isNew ? '正在创建章节…' : '正在保存章节…');
    try {
      let cid = editing ? editing.id : null;
      if (isNew) {
        const payload = { novel: editNovel };
        if ((editTitle || '').trim()) payload.title = editTitle.trim();
        const c = await api.post('/api/projects/' + projectId + '/chapters', payload);
        cid = c.id;
      } else {
        await api.patch('/api/projects/' + projectId + '/chapters/' + cid, { title: editTitle, novel: editNovel });
      }
      if (refs.length && cid) await uploadRefs(cid);
      toast.success(isNew ? '已创建章节' : '已保存「' + editTitle + '」');
      setCreating(false);
      setEditing(null);
      setEditDirty(false);
      onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function uploadRefs(chapterId) {
    let done = 0;
    for (const it of refs) {
      const fd = new FormData();
      fd.append('file', it.file);
      fd.append('mode', it.mode);
      fd.append('category', it.category || 'other');
      fd.append('chapter_id', chapterId);
      fd.append('description', it.description || '');
      try {
        await uploadForm('/api/projects/' + projectId + '/references', fd);
      } catch (e) {
        throw new Error('「' + (it.file.name || '参考图') + '」' + e.message + (done ? '；前 ' + done + ' 张已上传成功，可直接继续传剩下的' : ''));
      }
      done += 1;
      setRefs((prev) => prev.filter((x) => x.key !== it.key));
    }
    loadRefs();
    return done;
  }

  async function delRef(rid) {
    try {
      await api.del('/api/projects/' + projectId + '/references/' + rid);
      loadRefs();
    } catch (e) {
      toast.error(e.message);
    }
  }

  async function updateRef(rid, patch) {
    setSavedRefs((prev) => prev.map((r) => (r.id === rid ? { ...r, ...patch } : r)));
    try {
      await api.patch('/api/projects/' + projectId + '/references/' + rid, patch);
    } catch (e) {
      toast.error(e.message);
      loadRefs();
    }
  }

  async function submitRun(title) {
    setSubmitting(title);
    try {
      await onRun(title);
    } catch (e) {
      toast.error(e.message);
      setSubmitting(null);
    }
  }

  // 「生成剧本/分镜」（需求定稿：剧本和分镜合成一个环节）：起「写剧本/分镜」任务，先写剧本存盘再拆镜存盘，拆完接着写提示词。
  // 已有剧本或分镜先确认（旧分镜标作废、不删除）。本章有任务时按钮置灰，后端同章去重再挡一次（409）。
  async function submitStoryboard(c) {
    if (String(c.script || '').trim()) {
      const ok = await toast.confirm(
        '「' + c.title + '」已有剧本。重新生成会按原著重写剧本（不出图、不出视频）' + (c.shotCount > 0 ? '；本章已有 ' + c.shotCount + ' 个生成段，剧本写完后要在「剧本 / 提示词」里手动「重做提示词」' : '') + '。\n确定重新生成？',
        { danger: true, confirmLabel: '重新生成剧本' },
      );
      if (!ok) return;
    }
    setSbSubmitting(c.title);
    try {
      await api.post('/api/projects/' + projectId + '/chapters/' + c.id + '/script/rewrite', {});
      toast.info('已提交「' + c.title + '」生成剧本' + (c.shotCount ? '' : '（写完接着生成提示词，不出视频）'));
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSbSubmitting(null);
    }
  }

  // 「提示词撰写」：只给本章补写缺失的分镜视频提示词（不清分镜、不改剧本、不出视频），进分镜（文本）队列。
  // 按钮状态跟章节进度：本章有任务 → 置灰；没分镜 → 置灰；缺 N 镜 → 「提示词撰写（缺 N）」；已齐 → 置灰。
  // 后端同章去重再挡一次（409）。
  function promptWriteState(c, isRunningChapter) {
    const n = Number(c.missingPromptCount) || 0;
    const withVideo = Number(c.missingPromptWithVideo) || 0;
    const extra = withVideo ? '；另有 ' + withVideo + ' 镜已出视频但没有提示词，不补写' : '';
    if (isRunningChapter) return { label: n ? '提示词撰写（缺 ' + n + '）' : '提示词撰写', disabled: true, title: '本章有任务在跑，不能撰写提示词' };
    if (!c.shotCount) return { label: '生成提示词', disabled: !String(c.script || '').trim(), title: String(c.script || '').trim() ? '按剧本一场一场规划时刻、装段、逐段写提示词（不出视频）' : '本章还没有剧本，先「生成剧本」' };
    if (!n) return { label: '提示词已齐', disabled: true, title: '本章 ' + c.shotCount + ' 镜都已有视频提示词' + extra };
    return { label: '提示词撰写（缺 ' + n + '）', disabled: false, title: '只给本章缺提示词的 ' + n + ' 镜补写视频提示词（复用已有素材；不清分镜、不改剧本、不出视频）' + extra };
  }

  async function submitPromptWrite(c) {
    setPwSubmitting(c.title);
    try {
      const r = await api.post('/api/projects/' + projectId + '/chapters/' + c.id + '/write-prompts');
      toast.info('已提交「' + c.title + '」提示词撰写（' + (r && r.missing != null ? '缺 ' + r.missing + ' 镜，' : '') + '只跑文本，不出视频）');
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setPwSubmitting(null);
    }
  }

  // 「检查资产」+ 徽标：只对缺件单模式（asset_mode=gap-list）的项目显示，其它项目界面不变。
  // 检查只读本章需求、登记库里同名唯一的音色、写缺件单（草稿\IC缺件单），不提交任何任务、不出图。
  function assetBadge(c) {
    if (c.assetMode !== 'gap-list') return null;
    const at = c.assetCheckedAt ? new Date(c.assetCheckedAt).toLocaleString() : '';
    const file = c.assetGapFile ? '；缺件单：' + c.assetGapFile : '';
    const rv = Number(c.assetReview) || 0;
    if (c.assetState === 'missing') return { text: '缺件 ' + (Number(c.assetMissing) || 0), cls: 'text-[var(--danger,#e5484d)]', title: '最近检查 ' + at + file + (rv ? '；另有 ' + rv + ' 项 IC 自生成待资产管理复核' : '') };
    if (c.assetState === 'complete' && rv) return { text: '待复核 ' + rv, cls: 'text-[var(--warning,#f5a524)]', title: '资产齐全（IC 自生成的先算齐），' + rv + ' 项待资产管理复核；最近检查 ' + at + file };
    if (c.assetState === 'complete') return { text: '资产齐全', cls: 'text-[var(--success,#30a46c)]', title: '最近检查 ' + at };
    if (c.assetState === 'reference') return { text: '资产参考', cls: 'text-[var(--fg-4)]', title: '剧本前清单，仅供参考、不拦；最近检查 ' + at + file };
    return { text: '资产未检查', cls: 'text-[var(--fg-4)]', title: '点「检查资产」核对本章需要的人物/场景/道具/音色' };
  }

  async function submitAssetCheck(c) {
    setAcSubmitting(c.title);
    try {
      const r = await api.post('/api/projects/' + projectId + '/chapters/' + c.id + '/asset-check');
      const s = (r && r.summary) || {};
      const reg = (r && r.registered && r.registered.filter((x) => !x.error).length) || 0;
      const msg = '「' + c.title + '」资产检查：' + (s.missing ? '缺 ' + s.missing + ' 项' : '齐全') + (s.review ? '，待复核 ' + s.review : '') + (reg ? '，已登记音色 ' + reg : '') + (r && r.gapFile ? '；缺件单 ' + r.gapFile : '');
      if (s.missing) toast.error(msg); else toast.info(msg);
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setAcSubmitting(null);
    }
  }

  // 资产分析（Andy 11-26：章节页加「生成全部资产」「生成资产」）：起 IC 资产分析任务（读规则 → 读原著 → 地点表、戏份说明、缺图单），不出图
  const [aaSubmitting, setAaSubmitting] = useState('');
  const chapterNoOf = (c) => { const m = String((c && c.title) || '').match(/第\s*(\d+)\s*章/); return m ? Number(m[1]) : Number(c && c.seq) || 0; };
  async function submitAssetAnalyze(range, key) {
    setAaSubmitting(key);
    try {
      await api.post('/api/projects/' + projectId + '/assets/analyze', { chapters: range });
      toast.success('已提交资产分析：第 ' + range[0] + (range[1] !== range[0] ? '–' + range[1] : '') + ' 章（读原著定地点表、戏份说明和缺图单，在「任务」里看进度）');
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setAaSubmitting('');
    }
  }

  async function handleStop(chapter) {
    setStopping(true);
    try {
      await onStop(chapter);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setStopping(false);
    }
  }

  async function removeChapter(c) {
    if (!(await toast.confirm('删除「' + c.title + '」及其分镜？此操作不可逆。', { danger: true }))) return;
    setBusy('正在删除章节…');
    try {
      await api.del('/api/projects/' + projectId + '/chapters/' + c.id);
      toast.success('已删除「' + c.title + '」');
      onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function persistReorder(list) {
    try {
      await api.patch('/api/projects/' + projectId + '/chapters', { ids: list.map((c) => c.id) });
      onRefresh();
    } catch (e) {
      toast.error(e.message);
      onRefresh();
    }
  }

  function handleDrop(to) {
    const from = dragIndex;
    setDragIndex(null);
    setOverIndex(null);
    if (from === null || from === to) return;
    const next = [...order];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setOrder(next);
    persistReorder(next);
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Structure"
        title="章节管理"
        description="先规划整本书的章节骨架，再逐章生成。素材库全项目共用，分镜在「分镜审查」里查看。"
        actions={
          canEdit || canGenerate ? (
            <>
              {canEdit ? (
                <Button variant="primary" size="md" onClick={openCreate}>
                  <Plus size={14} /> 新增章节
                </Button>
              ) : null}
              {canGenerate && features.buttons?.generate !== false ? (
                <>
                  <Button variant="secondary" size="md" data-batch-open title="多章批量重出：勾验收不过的镜或填章和镜号，按章串行重写出片，上线重启后接着跑" disabled={!chapters.length} onClick={() => setBatchOpen(true)}>
                    <MessageSquareWarning size={13} /> 批量重出
                  </Button>
                  <Button variant="secondary" size="md" disabled={!chapters.length || allChaptersRunning} onClick={() => submitRun(null)}>
                    <Play size={13} /> 生成全部章节
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    title="全书资产分析：按场景生命周期读原著，定地点表（一个地点一套资产）、写戏份说明、出缺图单；不出图"
                    loading={aaSubmitting === '__all__'}
                    disabled={!chapters.length || !!aaSubmitting}
                    onClick={() => { const nos = chapters.map(chapterNoOf).filter((n) => n > 0); submitAssetAnalyze([Math.min(...nos), Math.max(...nos)], '__all__'); }}
                  >
                    <BookOpen size={13} /> 生成全部资产
                  </Button>
                </>
              ) : null}
            </>
          ) : null
        }
      />

      {order.length ? (
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(236px,1fr))]">
          {order.map((c, i) => {
            const isRunningChapter = isChapterRunning(c.title);
            const pct = c.shotCount ? Math.round((c.doneCount / c.shotCount) * 100) : 0;
            const loading = (submitting === c.title && !isRunningChapter) || (isRunningChapter && stopping);
            return (
              <article
                key={c.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (overIndex !== i) setOverIndex(i);
                }}
                onDrop={() => handleDrop(i)}
                className={clsx(
                  'panel panel-hover group relative flex flex-col overflow-hidden',
                  overIndex === i && dragIndex !== null && dragIndex !== i && 'border-[color-mix(in_srgb,var(--accent)_55%,transparent)] shadow-[0_0_0_3px_rgba(232,177,92,.10)]',
                  dragIndex === i && 'opacity-60',
                )}
              >
                <div className="relative aspect-video overflow-hidden bg-black/35">
                  {c.poster ? (
                    <img src={fileUrl(projectId, c.poster)} alt={c.title} loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[radial-gradient(120%_120%_at_30%_0%,rgba(255,255,255,.05),transparent_60%)] text-[var(--fg-4)]">
                      <BookOpen size={20} />
                      <span className="font-mono text-[10px]">CHAPTER {String(i + 1).padStart(2, '0')}</span>
                    </div>
                  )}
                  <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,transparent_55%,rgba(0,0,0,.5))]" />

                  {canEdit ? (
                    <button
                      type="button"
                      draggable
                      title="拖拽排序"
                      aria-label="拖拽排序"
                      onDragStart={(e) => {
                        setDragIndex(i);
                        try {
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', String(i));
                        } catch {
                          /* noop */
                        }
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setOverIndex(null);
                      }}
                      className="absolute left-2.5 top-2.5 cursor-grab rounded-lg border border-white/10 bg-black/50 p-1.5 text-white/70 opacity-0 backdrop-blur transition-all duration-200 hover:text-white active:cursor-grabbing group-hover:opacity-100"
                    >
                      <GripVertical size={13} />
                    </button>
                  ) : null}

                  {canEdit && features.buttons?.delete !== false ? (
                    <button
                      type="button"
                      title="删除章节"
                      aria-label={'删除 ' + c.title}
                      onClick={() => removeChapter(c)}
                      className="absolute right-2.5 top-2.5 rounded-lg border border-white/10 bg-black/50 p-1.5 text-white/70 opacity-0 backdrop-blur transition-all duration-200 hover:border-[color-mix(in_srgb,var(--danger)_45%,transparent)] hover:text-[var(--danger)] group-hover:opacity-100"
                    >
                      <X size={13} />
                    </button>
                  ) : null}

                  <div className="absolute bottom-2.5 left-2.5">
                    <StatusPill status={c.genStatus === 'running' ? 'running' : c.genStatus === 'done' ? 'done' : c.genStatus === 'failed' ? 'failed' : 'pending'}>
                      {GEN_LABEL[c.genStatus] || c.status}
                    </StatusPill>
                    {c.waitAssets && c.waitAssets.stuck && c.waitAssets.stuck.length ? (
                      <span title={c.waitAssets.stuck.map((x) => '「' + x.name + '」' + x.why).join('；')} className="ml-1.5"><StatusPill status="failed">出图卡住 {c.waitAssets.stuck.length}</StatusPill></span>
                    ) : c.waitAssets && c.waitAssets.waiting && c.waitAssets.waiting.length ? (
                      <span title={'第 ' + c.waitAssets.waiting.join('、') + ' 镜在等图；资产审过写回后自动续出'} className="ml-1.5"><StatusPill status="pending">等图 {c.waitAssets.waiting.length}</StatusPill></span>
                    ) : null}
                    {c.leadInStale && c.leadInStale.length ? (
                      <span title={'第 ' + c.leadInStale.join('、') + ' 镜开头接的是上一镜换下来的旧片尾帧；按意见重出会自动带上它们'} className="ml-1.5"><StatusPill status="failed">承接已过期 {c.leadInStale.length}</StatusPill></span>
                    ) : null}
                    {c.storyboardStale ? (
                      <span title="本章剧本在拆分镜之后改过，分镜还是按旧剧本拆的；整章重拆后再导出" className="ml-1.5"><StatusPill status="failed">剧本已变、分镜过期</StatusPill></span>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-col gap-2.5 p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="m-0 font-mono text-[9.5px] tracking-[.14em] text-[var(--fg-4)]">CHAPTER {String(i + 1).padStart(2, '0')}</p>
                      <h3 className="m-0 mt-0.5 truncate text-[14px] font-medium text-[var(--fg)]" title={c.title}>
                        {c.title}
                      </h3>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Progress value={pct} tone={c.genStatus === 'done' ? 'success' : c.genStatus === 'failed' ? 'danger' : 'accent'} height={3} />
                    <div className="flex items-center justify-between text-[10.5px] text-[var(--fg-4)]">
                      <span className="inline-flex items-center gap-1">
                        <Clapperboard size={10} className="opacity-70" />
                        {c.shotCount ? c.doneCount + ' / ' + c.shotCount + ' 镜' : '暂无分镜'}
                      </span>
                      <span>{isRunningChapter ? '正在生成' : pct ? pct + '%' : ''}</span>
                    </div>
                    <div className="flex items-center gap-1 text-[10.5px] text-[var(--fg-4)]">
                      <FileText size={10} className="opacity-70" />
                      {c.script ? c.script.length.toLocaleString() + ' 字剧本' : '无剧本'}
                      {(() => {
                        const b = assetBadge(c);
                        return b ? (
                          <span data-testid="asset-badge" className={clsx('ml-auto', b.cls)} title={b.title}>
                            {b.text}
                          </span>
                        ) : null;
                      })()}
                    </div>
                    {dupLines(c.duplicates).map((t) => (
                      <p key={t} className="m-0 text-[10.5px] leading-relaxed text-[var(--fg-4)]" title="成片验收提醒，不影响出片和导出；原话在分镜页">{t}</p>
                    ))}
                  </div>

                  {canEdit || canGenerate ? (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {canGenerate && features.buttons?.generate !== false ? (
                        <>
                          {isRunningChapter ? (
                            <Button variant="danger" size="xs" className="min-w-[4.5rem] flex-1" loading={stopping} onClick={() => handleStop(c.title)}>
                              <Square size={11} /> 停止
                            </Button>
                          ) : (
                            <Button
                              variant="primary"
                              size="xs"
                              className="min-w-[4.5rem] flex-1"
                              loading={loading}
                              disabled={isRunningChapter || loading}
                              title={runButtonState(c).title}
                              onClick={() => submitRun(c.title)}
                            >
                              <Play size={11} /> {runButtonState(c).label}
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            size="xs"
                            className="min-w-[5.5rem] flex-1"
                            title={isRunningChapter ? '本章有任务在跑，不能生成剧本' : !c.novel ? '本章没有原著正文' : '按原著写剧本，写完接着生成提示词（不出视频）'}
                            loading={sbSubmitting === c.title}
                            disabled={isRunningChapter || loading || sbSubmitting === c.title || !c.novel}
                            onClick={() => submitStoryboard(c)}
                          >
                            <Layers size={11} /> 生成剧本
                          </Button>
                          {(() => {
                            const pw = promptWriteState(c, isRunningChapter);
                            return (
                              <Button
                                variant="secondary"
                                size="xs"
                                className="min-w-[5.5rem] flex-1"
                                data-testid="prompt-write-btn"
                                title={pw.title}
                                loading={pwSubmitting === c.title}
                                disabled={pw.disabled || loading || pwSubmitting === c.title}
                                onClick={() => submitPromptWrite(c)}
                              >
                                <Wand2 size={11} /> {pw.label}
                              </Button>
                            );
                          })()}
                          {c.assetMode === 'gap-list' ? (
                            <Button
                              variant="secondary"
                              size="xs"
                              className="min-w-[5.5rem] flex-1"
                              data-testid="asset-check-btn"
                              title="核对本章需要的人物/场景/道具/音色是否已入库：缺的写进缺件单（草稿\IC缺件单），库里同名唯一的音色自动登记；不提交任务、不出图"
                              loading={acSubmitting === c.title}
                              disabled={acSubmitting === c.title}
                              onClick={() => submitAssetCheck(c)}
                            >
                              <BookOpen size={11} /> 检查资产
                            </Button>
                          ) : null}
                          <Button
                            variant="secondary"
                            size="xs"
                            className="min-w-[5.5rem] flex-1"
                            title="本章资产分析：本章出现的场景、人物服装、道具按生命周期读原著，登记地点表、写戏份说明、出缺图单；不出图"
                            loading={aaSubmitting === c.id}
                            disabled={!!aaSubmitting || !chapterNoOf(c)}
                            onClick={() => submitAssetAnalyze([chapterNoOf(c), chapterNoOf(c)], c.id)}
                          >
                            <BookOpen size={11} /> 生成资产
                          </Button>
                        </>
                      ) : null}
                      {canEdit ? (
                        <>
                          <Button variant="secondary" size="iconSm" title="剧本 / 提示词" aria-label="剧本 / 提示词" onClick={() => setScripting(c)}>
                            <FileText size={13} />
                          </Button>
                          <Button variant="secondary" size="iconSm" title={'审片意见：看、加、按意见重出' + (openNotes[c.title] ? '（' + openNotes[c.title] + ' 条没解决）' : '')} aria-label="审片意见" onClick={() => setReviewing(c)}>
                            <MessageSquareWarning size={13} className={openNotes[c.title] ? 'text-[var(--danger,#e5484d)]' : ''} />
                            {openNotes[c.title] ? <span className="ml-0.5 text-[10px] font-semibold text-[var(--danger,#e5484d)]">{openNotes[c.title]}</span> : null}
                          </Button>
                          <Button variant="secondary" size="iconSm" title="编辑章节" aria-label="编辑章节" onClick={() => openEdit(c)}>
                            <Pencil size={13} />
                          </Button>
                          <Button variant="secondary" size="iconSm" title="生成操作" aria-label="生成操作" onClick={() => setOperating(c)}>
                            <SlidersHorizontal size={13} />
                          </Button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="panel">
          <EmptyState
            icon={BookOpen}
            title="还没有章节"
            description="新增章节并粘贴本章小说原文；标题留空会自动命名为「第 N 章」。"
            action={
              canEdit ? (
                <Button variant="primary" size="md" onClick={openCreate}>
                  <Plus size={14} /> 新增章节
                </Button>
              ) : null
            }
          />
        </div>
      )}

      <Modal
        open={creating || !!editing}
        onOpenChange={(o) => {
          if (!o && !busy) {
            setCreating(false);
            setEditing(null);
          }
        }}
        title={creating ? '新建章节' : '编辑章节'}
        description={creating ? '标题可留空，自动命名为「第 N 章」；建议同时粘贴本章原文。' : editing ? editing.title : ''}
        size="xl"
        footer={
          <>
            <Button variant="ghost" size="md" disabled={!!busy} onClick={() => { setCreating(false); setEditing(null); }}>
              取消
            </Button>
            <Button
              variant="primary"
              size="md"
              loading={!!busy}
              disabled={creating ? false : !editDirty && !refs.length}
              onClick={saveChapter}
            >
              保存本章
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="章节标题">
            <Input value={editTitle} onChange={(e) => { setEditTitle(e.target.value); setEditDirty(true); }} placeholder={creating ? '留空自动命名为「第 N 章」' : '章节标题'} />
          </Field>
          <Field label="本章小说原文" hint={editNovel ? editNovel.length.toLocaleString() + ' 字' : undefined}>
            <Textarea
              rows={9}
              value={editNovel}
              onChange={(e) => { setEditNovel(e.target.value); setEditDirty(true); }}
              placeholder="粘贴或编辑本章原文…"
              className="min-h-[170px]"
            />
          </Field>
          <p className="m-0 text-[10.5px] leading-relaxed text-[var(--fg-4)]">
          </p>
          <div className="flex flex-col gap-2">
            <span className="text-[12.5px] font-medium text-[var(--fg-2)]">参考图片素材</span>
            <ReferencePicker
              projectId={projectId}
              items={refs}
              onChange={setRefs}
              saved={chapterRefs}
              onUpdateSaved={updateRef}
              onDeleteSaved={delRef}
              allowAdd={vision}
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={!!operating}
        onOpenChange={(o) => !o && setOperating(null)}
        title={'生成操作' + (operating ? ' · ' + operating.title : '')}
        description="整章重跑、分阶段运行与重新拆分分镜都在这里。"
        size="lg"
      >
        {operating ? (
          <ChapterOps
            projectId={projectId}
            chapter={operating}
            running={isChapterRunning(operating.title)}
            runningChapter={isChapterRunning(operating.title) ? operating.title : null}
            onRun={onRun}
            onStop={() => onStop(operating.title)}
            onRefresh={onRefresh}
            onGoLogs={() => {
              setOperating(null);
              onGoLogs && onGoLogs();
            }}
          />
        ) : null}
      </Modal>

      <BusyOverlay show={!!busy} text={busy} />

      {scripting ? (
        <ScriptDialog
          key={scripting.id}
          projectId={projectId}
          chapter={scripting}
          running={isChapterRunning(scripting.title)}
          onRefresh={onRefresh}
          onClose={() => setScripting(null)}
        />
      ) : null}
      {batchOpen ? <BatchFixDialog projectId={projectId} onClose={() => { setBatchOpen(false); loadOpenNotes(); }} /> : null}
      {reviewing ? <ReviewNotesDialog key={reviewing.id} projectId={projectId} chapter={reviewing} onClose={() => { setReviewing(null); loadOpenNotes(); }} /> : null}
    </div>
  );
}
