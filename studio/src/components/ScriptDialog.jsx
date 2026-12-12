import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Sparkles, Wand2 } from 'lucide-react';
import { api } from '../lib/api.js';
import { Button, Field, Segmented, Textarea } from './ui.jsx';
import LongText from './LongText.jsx';
import { BusyOverlay, Modal } from './overlays.jsx';
import { useToast } from './toast.jsx';

const LINK_ZH = { head: '衔接首帧', none: '无需衔接' };
const linkOf = (s) => { try { const c = typeof s.cut_in === 'string' ? (s.cut_in ? JSON.parse(s.cut_in) : null) : s.cut_in; return c && c.state ? c : null; } catch { return null; } };
const placeOf = (s) => String(s.scene_name || '').replace(/^【|】$/g, '').split('｜').pop() || '（没写地点）';

// 章节「剧本 / 提示词」（需求「分镜并进提示词」第五节）：剧本页签写剧本（AI 生成剧本写完自动接生成提示词）；
// 提示词页签按「场 → 生成段」列出时长、衔接、在场、台词、中文画面摘要、提示词全文，可就地查看和手动调整。
export default function ScriptDialog({ projectId, chapter, running, onRefresh, onClose }) {
  const toast = useToast();
  const initial = chapter.script || '';
  const [tab, setTab] = useState('script');
  const [text, setText] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [instruction, setInstruction] = useState('');
  const [showNovel, setShowNovel] = useState(false);
  const [busy, setBusy] = useState(null);
  const [shots, setShots] = useState(null);
  const [assets, setAssets] = useState([]);
  const [open, setOpen] = useState({});
  const [edit, setEdit] = useState(null);
  const dirty = text !== saved;
  const hasSaved = !!saved.trim();

  async function loadShots() {
    try {
      const [list, as] = await Promise.all([api.get('/api/projects/' + projectId + '/shots'), api.get('/api/projects/' + projectId + '/assets')]);
      setShots((list || []).filter((s) => s.chapter === chapter.title).sort((a, b) => a.idx - b.idx));
      setAssets(as || []);
    } catch (e) { toast.error(e.message); setShots([]); }
  }
  useEffect(() => { loadShots(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [chapter.id]);

  const nameOf = useMemo(() => { const m = new Map(assets.map((a) => [a.id, a.name])); return (ids) => (ids || []).map((id) => m.get(id)).filter(Boolean); }, [assets]);
  // 分镜（segment_no）→ 子镜头；旧镜没有分镜号的各自算一个分镜
  const segments = useMemo(() => {
    const out = [];
    for (const s of shots || []) {
      const no = Number(s.segment_no) || 0;
      const last = out[out.length - 1];
      if (no > 0 && last && last.no === no) last.shots.push(s); else out.push({ no, key: no > 0 ? 'seg' + no : 'shot' + s.id, shots: [s] });
    }
    return out;
  }, [shots]);

  async function submitScript(requirement) {
    if (running) return;
    if (hasSaved && !requirement && !(await toast.confirm('AI 会按原著重写本章剧本并覆盖现有内容，继续？', { danger: true }))) return;
    setBusy('正在提交…');
    try {
      await api.post('/api/projects/' + projectId + '/chapters/' + chapter.id + '/script/rewrite', { ...(requirement ? { requirement } : {}) });
      toast.info((requirement && hasSaved ? '已提交「改写剧本」：在现有剧本上按要求局部改' : '已提交「生成剧本」') + '，写完会自动保存' + ((shots || []).length ? '' : '，并接着生成提示词'));
      onRefresh && onRefresh();
    } catch (e) { toast.error(e.message); } finally { setBusy(null); }
  }

  async function submitPrompts(plan) {
    if (running) return;
    if (plan && (shots || []).length && !(await toast.confirm('按剧本重新拆段、重写本章全部提示词：现有 ' + shots.length + ' 个生成段写完后标作废（不删除、视频保留）。继续？', { danger: true, confirmLabel: '重做提示词' }))) return;
    setBusy('正在提交…');
    try {
      const r = await api.post('/api/projects/' + projectId + '/chapters/' + chapter.id + '/write-prompts', plan ? { plan: true } : {});
      toast.info(r && r.plan ? '已提交「生成提示词」：按剧本一场一场规划、装段、逐段写（共 ' + r.total + ' 场）' : '已提交提示词撰写（补写缺的 ' + ((r && r.missing) || 0) + ' 段）');
      onRefresh && onRefresh();
    } catch (e) { toast.error(e.message); } finally { setBusy(null); }
  }

  async function save() {
    if (running || !dirty) return;
    setBusy('正在保存剧本…');
    try {
      const c = await api.patch('/api/projects/' + projectId + '/chapters/' + chapter.id, { script: text });
      const next = c && c.script != null ? c.script : text;
      setText(next);
      setSaved(next);
      toast.success('剧本已保存');
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function saveShot() {
    if (!edit) return;
    setBusy('正在保存子镜头…');
    try {
      await api.patch('/api/projects/' + projectId + '/shots/' + edit.id, { visual: edit.visual, video_prompt: edit.video_prompt, duration: Number(edit.duration) || 1 });
      toast.success('已保存第 ' + edit.idx + ' 个子镜头');
      setEdit(null);
      loadShots();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={'剧本 / 提示词 · ' + chapter.title}
      description="先写剧本，再按剧本一场一场写提示词；AI 生成会自动保存。"
      size="xl"
      footer={
        <>
          <Button variant="ghost" size="md" disabled={!!busy} onClick={onClose}>
            关闭
          </Button>
          {tab === 'script' ? (
            <Button variant="primary" size="md" loading={!!busy} disabled={running || !dirty || !!busy} onClick={save}>
              保存剧本
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented value={tab} onChange={setTab} options={[{ value: 'script', label: '剧本' }, { value: 'storyboard', label: '提示词' + (shots && shots.length ? '（' + segments.length + ' 场）' : '') }]} />
          {tab === 'script' ? (
            <span className="inline-flex items-center gap-2 text-[11.5px] text-[var(--fg-3)]">
              <FileText size={12} className="opacity-70" />
              {hasSaved ? '已有剧本' : '待生成'}
              <span className="text-[var(--fg-4)]">· {text.length.toLocaleString()} 字</span>
              <Button variant="ghost" size="xs" onClick={() => setShowNovel((v) => !v)}>{showNovel ? '收起本章原文' : '查看本章原文'}</Button>
            </span>
          ) : null}
        </div>

        {running ? <p className="m-0 text-[11.5px] leading-relaxed text-[var(--accent)]">本章有任务在跑，运行中不可修改。</p> : null}

        {tab === 'script' ? (
          <>
            {showNovel ? (
              <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[var(--line)] bg-black/20 p-3 text-[12px] leading-relaxed text-[var(--fg-3)]">
                {chapter.novel ? chapter.novel : '本章还没有小说原文。'}
              </div>
            ) : null}
            <Field label="剧本正文">
              <LongText rows={18} value={text} onChange={(e) => setText(e.target.value)} placeholder="【第1场｜时段｜地点】……（也可以点下方 AI 生成剧本）" />
            </Field>
          </>
        ) : (
          <div className="flex flex-col gap-2" data-testid="storyboard-tab">
            {shots == null ? <p className="m-0 text-[12px] text-[var(--fg-4)]">读取中…</p> : null}
            {shots && !shots.length ? <p className="m-0 rounded-xl border border-dashed border-[var(--line)] p-4 text-center text-[12px] text-[var(--fg-4)]">未生成</p> : null}
            {segments.map((g, gi) => {
              const isOpen = !!open[g.key];
              const total = g.shots.reduce((n, s) => n + (Number(s.duration) || 0), 0);
              return (
                <div key={g.key} className="rounded-xl border border-[var(--line)] bg-white/[0.02]">
                  <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => setOpen((o) => ({ ...o, [g.key]: !isOpen }))}>
                    {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <span className="text-[12.5px] font-semibold text-[var(--fg)]">第 {g.no || gi + 1} 场</span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--fg-3)]">{placeOf(g.shots[0])}</span>
                    <span className="shrink-0 text-[11px] text-[var(--fg-4)]">{total} 秒 · {g.shots.length} 段 · 缺提示词 {g.shots.filter((x) => x.mode !== 'ui_insert' && !String(x.video_prompt || '').trim()).length}</span>
                  </button>
                  {isOpen ? (
                    <div className="flex flex-col gap-2 border-t border-[var(--line)] p-3">
                      {g.shots.map((s) => {
                        const link = linkOf(s);
                        const editing = edit && edit.id === s.id;
                        return (
                          <div key={s.id} className="rounded-lg border border-[var(--line)] bg-black/20 p-2.5 text-[11.5px] leading-relaxed text-[var(--fg-2)]">
                            <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--fg-4)]">
                              <span className="font-semibold text-[var(--fg-2)]">第 {s.idx} 段</span>
                              <span>{s.duration} 秒</span>
                              <span>{link ? LINK_ZH[link.state] || link.state : '衔接未标'}</span>
                              {s.mode === 'ui_insert' ? <span>插入镜</span> : null}
                              <span className="min-w-0 flex-1 truncate">在场：{nameOf(s.character_ids).join('、') || '—'}</span>
                              {!editing && !running ? <Button variant="ghost" size="xs" onClick={() => setEdit({ id: s.id, idx: s.idx, visual: s.visual || '', video_prompt: s.video_prompt || '', duration: s.duration })}>调整</Button> : null}
                            </div>
                            {s.dialogue ? <div className="whitespace-pre-wrap text-[var(--fg)]">{s.dialogue}</div> : null}
                            {editing ? (
                              <div className="mt-2 flex flex-col gap-2">
                                <Field label="中文画面摘要"><Textarea rows={3} value={edit.visual} onChange={(e) => setEdit({ ...edit, visual: e.target.value })} /></Field>
                                <Field label="提示词"><Textarea rows={12} value={edit.video_prompt} onChange={(e) => setEdit({ ...edit, video_prompt: e.target.value })} className="font-mono text-[11px]" /></Field>
                                <Field label="时长（秒）"><Textarea rows={1} value={String(edit.duration)} onChange={(e) => setEdit({ ...edit, duration: e.target.value })} /></Field>
                                <div className="flex gap-2"><Button variant="primary" size="xs" onClick={saveShot}>保存</Button><Button variant="ghost" size="xs" onClick={() => setEdit(null)}>取消</Button></div>
                              </div>
                            ) : (
                              <>
                                <div className="mt-1 text-[var(--fg-3)]">画面：{s.visual || '—'}</div>
                                {s.mode === 'ui_insert' ? <div className="text-[var(--fg-4)]">屏幕字插入镜，不写提示词</div> : (
                                  <details className="mt-1"><summary className="cursor-pointer text-[var(--fg-4)]">提示词{String(s.video_prompt || '').trim() ? '（' + String(s.video_prompt).length + ' 字）' : '（还没写）'}</summary>
                                    <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-black/30 p-2 font-mono text-[10.5px] text-[var(--fg-3)]">{s.video_prompt || ''}</pre>
                                  </details>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-col gap-3 rounded-xl border border-[var(--line)] bg-white/[0.02] p-3.5">
          {tab === 'script' ? (
            <>
              <div className="flex flex-col gap-0.5">
                <strong className="text-[12.5px] font-semibold text-[var(--fg)]">AI 剧本</strong>
                <span className="text-[11px] leading-relaxed text-[var(--fg-4)]">按原著写本章剧本，写完自动保存{(shots || []).length ? '' : '，并接着生成提示词'}。</span>
              </div>
              <Button variant="primary" size="sm" disabled={running || !!busy || !chapter.novel} onClick={() => submitScript('')}>
                <Sparkles size={13} /> AI 生成剧本
              </Button>
              <Field label="改写要求">
                <Textarea rows={2} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="例如：第 2 场的冲突再强一点、台词更口语…" />
              </Field>
              <Button variant="secondary" size="sm" disabled={running || !!busy || !instruction.trim()} onClick={() => submitScript(instruction.trim())}>
                <Wand2 size={13} /> AI 改写剧本
              </Button>
            </>
          ) : (
            <>
              <div className="flex flex-col gap-0.5">
                <strong className="text-[12.5px] font-semibold text-[var(--fg)]">AI 提示词</strong>
                <span className="text-[11px] leading-relaxed text-[var(--fg-4)]">按剧本一场一场规划时刻、系统装段、逐段写提示词；不出图、不出片。</span>
              </div>
              <Button variant="primary" size="sm" disabled={running || !!busy || !hasSaved} onClick={() => submitPrompts(false)}>
                <Sparkles size={13} /> {(shots || []).length ? '补写缺的提示词' : '生成提示词'}
              </Button>
              {(shots || []).length ? (
                <Button variant="secondary" size="sm" disabled={running || !!busy || !hasSaved} onClick={() => submitPrompts(true)}>
                  <Wand2 size={13} /> 重做提示词（按剧本重新拆段）
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      <BusyOverlay show={!!busy} text={busy} />
    </Modal>
  );
}
