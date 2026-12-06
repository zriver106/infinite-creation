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

// 章节「剧本/分镜」（需求定稿第四节）：剧本、分镜两个页签。AI 生成剧本/分镜一次出两样（起「写剧本/分镜」任务，结果由任务落库）；
// 改写时可选只改剧本、只改分镜或两样一起。分镜页签按「分镜（场景）→ 子镜头」两层列出，可就地查看和改画面、机位、时长。
export default function ScriptDialog({ projectId, chapter, running, onRefresh, onClose }) {
  const toast = useToast();
  const initial = chapter.script || '';
  const [tab, setTab] = useState('script');
  const [text, setText] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [instruction, setInstruction] = useState('');
  const [part, setPart] = useState('both');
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

  async function submitAi(p, requirement) {
    if (running) return;
    const what = p === 'script' ? '剧本' : p === 'storyboard' ? '分镜' : '剧本和分镜';
    const exists = (p !== 'storyboard' && hasSaved) || (p !== 'script' && (shots || []).length);
    if (exists && !(await toast.confirm('AI 会重新写本章' + what + '并覆盖现有内容（旧分镜标作废、不删除），继续？', { danger: true }))) return;
    setBusy('正在提交…');
    try {
      await api.post('/api/projects/' + projectId + '/chapters/' + chapter.id + '/script/rewrite', { part: p, ...(requirement ? { requirement } : {}) });
      toast.info('已提交「写' + what + '」任务，写完会自动保存' + (p !== 'script' ? '，拆完分镜接着写提示词' : ''));
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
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
      await api.patch('/api/projects/' + projectId + '/shots/' + edit.id, { visual: edit.visual, camera: edit.camera, duration: Number(edit.duration) || 1 });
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
      title={'剧本/分镜 · ' + chapter.title}
      description="剧本先写，分镜只照剧本拆；AI 生成会自动保存。"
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
          <Segmented value={tab} onChange={setTab} options={[{ value: 'script', label: '剧本' }, { value: 'storyboard', label: '分镜' + (shots && shots.length ? '（' + segments.length + '）' : '') }]} />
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
              <LongText rows={18} value={text} onChange={(e) => setText(e.target.value)} placeholder="【第1场｜时段｜地点】……（也可以点下方 AI 生成剧本/分镜）" />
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
                    <span className="text-[12.5px] font-semibold text-[var(--fg)]">分镜 {g.no || gi + 1}</span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--fg-3)]">{placeOf(g.shots[0])}</span>
                    <span className="shrink-0 text-[11px] text-[var(--fg-4)]">{total} 秒 · {g.shots.length} 个子镜头</span>
                  </button>
                  {isOpen ? (
                    <div className="flex flex-col gap-2 border-t border-[var(--line)] p-3">
                      {g.shots.map((s) => {
                        const link = linkOf(s);
                        const editing = edit && edit.id === s.id;
                        return (
                          <div key={s.id} className="rounded-lg border border-[var(--line)] bg-black/20 p-2.5 text-[11.5px] leading-relaxed text-[var(--fg-2)]">
                            <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--fg-4)]">
                              <span className="font-semibold text-[var(--fg-2)]">第 {s.idx} 个子镜头</span>
                              <span>{s.duration} 秒</span>
                              <span>{link ? LINK_ZH[link.state] || link.state : '衔接未标'}</span>
                              {s.mode === 'ui_insert' ? <span>插入镜</span> : null}
                              <span className="min-w-0 flex-1 truncate">在场：{nameOf(s.character_ids).join('、') || '—'}</span>
                              {!editing && !running ? <Button variant="ghost" size="xs" onClick={() => setEdit({ id: s.id, idx: s.idx, visual: s.visual || '', camera: s.camera || '', duration: s.duration })}>调整</Button> : null}
                            </div>
                            {s.dialogue ? <div className="whitespace-pre-wrap text-[var(--fg)]">{s.dialogue}</div> : null}
                            {editing ? (
                              <div className="mt-2 flex flex-col gap-2">
                                <Field label="画面"><Textarea rows={3} value={edit.visual} onChange={(e) => setEdit({ ...edit, visual: e.target.value })} /></Field>
                                <Field label="景别运镜"><Textarea rows={2} value={edit.camera} onChange={(e) => setEdit({ ...edit, camera: e.target.value })} /></Field>
                                <Field label="时长（秒）"><Textarea rows={1} value={String(edit.duration)} onChange={(e) => setEdit({ ...edit, duration: e.target.value })} /></Field>
                                <div className="flex gap-2"><Button variant="primary" size="xs" onClick={saveShot}>保存</Button><Button variant="ghost" size="xs" onClick={() => setEdit(null)}>取消</Button></div>
                              </div>
                            ) : (
                              <>
                                <div className="mt-1 text-[var(--fg-3)]">画面：{s.visual || '—'}</div>
                                <div className="text-[var(--fg-4)]">景别运镜：{s.camera || '—'}</div>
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
          <div className="flex flex-col gap-0.5">
            <strong className="text-[12.5px] font-semibold text-[var(--fg)]">AI 剧本/分镜</strong>
            <span className="text-[11px] leading-relaxed text-[var(--fg-4)]">一次写剧本再拆分镜，写完自动保存，拆完接着写提示词。</span>
          </div>
          <Button variant="primary" size="sm" disabled={running || !!busy || !chapter.novel} onClick={() => submitAi('both', '')}>
            <Sparkles size={13} /> AI 生成剧本/分镜
          </Button>
          <Field label="改写要求">
            <Textarea rows={2} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="例如：第 2 场的冲突再强一点、分镜开场先拍进店…" />
          </Field>
          <Segmented value={part} onChange={setPart} options={[{ value: 'both', label: '两样一起' }, { value: 'script', label: '只改剧本' }, { value: 'storyboard', label: '只改分镜' }]} />
          <Button variant="secondary" size="sm" disabled={running || !!busy || !instruction.trim() || (part === 'storyboard' && !hasSaved)} onClick={() => submitAi(part, instruction.trim())}>
            <Wand2 size={13} /> AI 改写
          </Button>
        </div>
      </div>

      <BusyOverlay show={!!busy} text={busy} />
    </Modal>
  );
}
