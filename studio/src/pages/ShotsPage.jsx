import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import LongText from '../components/LongText.jsx';
import { ChevronDown, Clapperboard, Clock, Download, Film, Hash, Package, Pencil, Play, Plus, Wand2, X } from 'lucide-react';
import { api, uploadForm } from '../lib/api.js';
import CostButton from '../components/CostButton.jsx';
import { fileUrl, STATUS_TEXT, withSession } from '../lib/format.js';
import { asArray, dialogueSpeakers, nameMatches, ASSET_CATEGORY_LABEL, VIDEO_MODE_LABELS } from '../lib/shared.js';
import { RatioMeta, ResolutionMeta } from '../components/visuals.jsx';
import { AssetCategoryIcon } from '../components/visuals.jsx';
import { Badge, Button, EmptyState, Input, Select, Spinner, StatusPill, Textarea } from '../components/ui.jsx';
import { BusyOverlay, Modal } from '../components/overlays.jsx';
import PageHeader from '../components/PageHeader.jsx';
import MaterialPicker from '../components/MaterialPicker.jsx';
import PromptHistory from '../components/PromptHistory.jsx';
import ChapterPicker from '../components/ChapterPicker.jsx';
import { ImageLightbox } from '../components/media.jsx';
import { useToast } from '../components/toast.jsx';
import { sceneGapText } from '../lib/sceneGaps.js';
import { dupLabel, dupLines } from '../lib/duplicates.js';

const MATERIAL_FIELD = { character: 'character_ids', scene: 'scene_ids', prop: 'prop_ids', costume: 'costume_ids', age: 'age_ids', audio: 'audio_ids' };

// 分镜视频类型（创建弹窗下拉）：全能参考 / 首尾帧 / 文生视频 / 图生视频
const SHOT_MODE_OPTIONS = [
  { value: 'reference', label: '全能参考' },
  { value: 'first_last', label: '首尾帧' },
  { value: 'text', label: '文生视频' },
  { value: 'image', label: '图生视频' },
];

export default function ShotsPage({ projectId, chapters = [], cursorId, onCursorChange, running = false, jobs = [], onRefresh, readOnly = false, canEdit = true, canGenerate = true, canExport = true, features = {} }) {
  const toast = useToast();
  const [shots, setShots] = useState([]);
  const [assets, setAssets] = useState([]);
  const [project, setProject] = useState(null);
  const [preview, setPreview] = useState(null);
  const [feedback, setFeedback] = useState({});
  const [zipping, setZipping] = useState(false);
  const [ask, setAsk] = useState(null);
  const [loading, setLoading] = useState(true);
  const [materialPicker, setMaterialPicker] = useState(null);
  const [busy, setBusy] = useState(null);
  // 单镜提交中：只锁这一镜的按钮，不拉全屏遮罩（否则点一下整个页面像卡死）
  const [submitting, setSubmitting] = useState('');
  // 提交锁：防止同一镜在 React 重渲染前被连点两次（状态更新是异步的，disabled 来不及生效）
  const submitLockRef = useRef(new Set());
  // 提交成功后先把任务记在本地：等父级任务列表刷新的空窗期内，按钮保持禁用，避免二次扣费
  const [localJobs, setLocalJobs] = useState({});
  // 手动编辑：视频提示词 / 视频时长（与经典界面共用同一套 PATCH 接口）
  const [editPrompt, setEditPrompt] = useState(null); // { shotId, value } | null
  const [editDuration, setEditDuration] = useState(null); // { shotId, value } | null
  const [savingEdit, setSavingEdit] = useState(''); // `${shotId}:prompt` / `${shotId}:duration`
  // 手动插入自定义分镜：insertAt = 插到哪一镜之前（{ chapter, idx } | null）
  const [insertAt, setInsertAt] = useState(null);
  const [historyShot, setHistoryShot] = useState(null);
  const [newShot, setNewShot] = useState({ scene_name: '', camera: '', visual: '', dialogue: '', duration: 5, video_prompt: '', mode: 'reference', scene_ids: [] });
  const [deletingShot, setDeletingShot] = useState('');
  // 首尾帧分镜：首帧/尾帧上传（仅 mode=first_last 时使用）
  const [newFirstFrame, setNewFirstFrame] = useState(null); // { path, name }
  const [newLastFrame, setNewLastFrame] = useState(null);
  const newFirstRef = useRef(null);
  const newLastRef = useRef(null);
  // 图生视频分镜：上传 1 张参考图（或从素材选择场景）
  const [newImagePath, setNewImagePath] = useState(null); // { path, name }
  const newImageRef = useRef(null);
  const [newScenePicker, setNewScenePicker] = useState(false);

  // 2026-11-26（Andy「成片 / 分镜审查 只能看到当前项目的」）：切项目时上一个项目的请求可能晚到（V2 成片 189 条要逐条 ffprobe），
  // 回来时项目已经换了就丢掉，不能把别的项目的列表盖到当前项目上；切项目先清空列表。
  const pidRef = useRef(projectId);
  pidRef.current = projectId;
  const load = useCallback(() => {
    const pid = projectId;
    const keep = (set) => (v) => { if (pidRef.current === pid) set(v); };
    const warn = (e) => { if (pidRef.current === pid) toast.error(e.message); };
    return Promise.all([
      api.get('/api/projects/' + pid + '/shots').then(keep(setShots)).catch(warn),
      api.get('/api/projects/' + pid + '/assets').then(keep(setAssets)).catch(warn),
      api.get('/api/projects/' + pid).then(keep(setProject)).catch(() => {}),
    ]);
  }, [projectId]);

  useEffect(() => { setShots([]); setAssets([]); }, [projectId]);

  // 轮询只拉分镜：素材/项目在生成期间基本不变，每 3 秒全量重拉会让整页（含其他视频）跟着重渲染。
  // 数据没变时直接返回旧数组（引用不变），React 就不会重渲染整张分镜表。
  const loadShots = useCallback(() => {
    const pid = projectId;
    return api
      .get('/api/projects/' + pid + '/shots')
      .then((list) => { if (pidRef.current === pid) setShots((prev) => (JSON.stringify(prev) === JSON.stringify(list) ? prev : list)); })
      .catch(() => {});
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
  }, [load]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(loadShots, 3000);
    return () => clearInterval(t);
  }, [running, loadShots]);

  const chapterTitle = chapters.find((c) => c.id === cursorId)?.title || '';
  const shown = chapterTitle ? shots.filter((s) => (s.chapter || '默认') === chapterTitle) : shots;
  const doneShots = shown.filter((s) => s.video_path && s.status === 'done');
  // 单分镜多候选：后端返回 videos 列表；老数据只有 video_path，做一条兼容候选。
  const candidatesOf = (s) => (Array.isArray(s.videos) && s.videos.length
    ? s.videos
    : (s.video_path ? [{ id: '__legacy__', video_path: s.video_path, selected: true, idx: 0, seed: s.seed }] : []));
  const selectedOf = (s) => {
    const cs = candidatesOf(s);
    return cs.find((v) => v.selected) || cs[0] || null;
  };
  const isActiveJob = (j) => j && (j.status === 'running' || j.status === 'queued');
  const chapterJobFor = (shot) =>
    jobs.find(
      (j) =>
        isActiveJob(j)
        && ((j.checkpoint?.chapter && j.checkpoint.chapter === shot.chapter)
          || (!j.checkpoint?.chapter && (j.type === 'create' || j.type === 'stage'))),
    );
  const activeChapterJob = jobs.find(
    (j) =>
      isActiveJob(j)
      && ((chapterTitle && j.checkpoint?.chapter === chapterTitle)
        || (!j.checkpoint?.chapter && (j.type === 'create' || j.type === 'stage'))),
  );

  const byId = (id) => assets.find((a) => a.id === id);
  const activeJobFor = (subject) => {
    const real = jobs.find(
      (j) => (j.status === 'running' || j.status === 'queued') && j.checkpoint && j.checkpoint.subject === subject,
    );
    if (real) return real;
    const local = localJobs[subject];
    if (local && Date.now() - local.at < 5 * 60_000) return local.job;
    return undefined;
  };

  // 父级任务列表一旦出现同一个任务，就清掉本地占位；超过 5 分钟也清，避免误锁
  useEffect(() => {
    setLocalJobs((prev) => {
      const keys = Object.keys(prev);
      if (!keys.length) return prev;
      const ids = new Set(jobs.map((j) => j.id));
      let changed = false;
      const next = { ...prev };
      for (const sid of keys) {
        const e = prev[sid];
        if (ids.has(e.job.id) || Date.now() - e.at > 5 * 60_000) {
          delete next[sid];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [jobs]);
  const charsOf = (s) => asArray(s.character_ids).map(byId).filter(Boolean);
  const scenesOf = (s) => asArray(s.scene_ids).map(byId).filter(Boolean);
  const propsOf = (s) => asArray(s.prop_ids).map(byId).filter(Boolean);
  const costumesOf = (s) => asArray(s.costume_ids).map(byId).filter(Boolean);
  const agesOf = (s) => asArray(s.age_ids).map(byId).filter(Boolean);
  const audiosOf = (s) => asArray(s.audio_ids).map(byId).filter(Boolean);

  // 分镜视频类型标签：显式 mode 优先；空 mode（历史分镜）按绑定素材推断（与后端 inferVideoMode 同口径）
  const modeLabelOf = (s) => {
    if (s.mode && VIDEO_MODE_LABELS[s.mode]) return VIDEO_MODE_LABELS[s.mode];
    const hasImage = charsOf(s).some((a) => a.image_path) || scenesOf(s).some((a) => a.image_path) || propsOf(s).some((a) => a.image_path);
    const hasAudio = audiosOf(s).length > 0 || charsOf(s).some((a) => a.voice_ref);
    if (!hasImage && !hasAudio) return '文生视频';
    if (!hasAudio && hasImage) return '图生视频';
    return '全能参考';
  };

  async function regen(shotId, render = true, append = false) {
    if (submitting) return;
    if (submitLockRef.current.has(shotId)) return;
    submitLockRef.current.add(shotId);
    const fb = (feedback[shotId] || '').trim();
    setSubmitting(shotId);
    try {
      const job = await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/regenerate', { feedback: fb || undefined, render, append });
      if (job && job.id) setLocalJobs((prev) => ({ ...prev, [shotId]: { job, at: Date.now() } }));
      if (sceneGapText(job)) toast.warn(sceneGapText(job));
      toast.success(append ? '已提交生成候选' : (render ? '已提交重生成' : '已提交：仅 LLM 改写提示词，不渲染视频'));
      if (fb) setFeedback((f) => ({ ...f, [shotId]: '' }));
      // 乐观更新这一镜的状态即可；任务列表/项目状态由 WebSocket 与后台轮询自然更新，
      // 这里不再主动触发父级全量刷新（每次点击会多出 3 个请求 + 整页重渲染）。
      setShots((list) =>
        list.map((x) => (x.id === shotId ? { ...x, status: render ? 'generating' : x.status, error: '' } : x)),
      );
      // 兜底对账：任务若秒失败（例如缺参考图），running 可能还没变 true 轮询就结束了，
      // 这里 2 秒后单独拉一次分镜，把乐观状态纠正为真实结果
      setTimeout(loadShots, 2000);
    } catch (e) {
      setShots((list) => list.map((x) => (x.id === shotId && x.status === 'generating' ? { ...x, status: 'pending' } : x)));
      toast.error(e.message);
    } finally {
      submitLockRef.current.delete(shotId);
      setSubmitting('');
    }
  }

  // 按现行规则重写并出片（Andy 12-13）：不带意见，按现行规则书重写提示词 → 出候选 → 验收（意见只用来核对毛病还在不在）
  async function ruleRewrite(shot) {
    if (submitting) return;
    setSubmitting(shot.id);
    try {
      await api.post('/api/projects/' + projectId + '/review-notes', { action: 'fix', chapter: shot.chapter, rule_only: true, shot_ids: [shot.id], export: false });
      toast.success('已起「按现行规则重写并出片」：第' + shot.idx + '镜');
      setTimeout(loadShots, 2000);
    } catch (e) { toast.error(e.message); } finally { setSubmitting(''); }
  }

  function onRegen(shotId) {
    if ((feedback[shotId] || '').trim()) setAsk(shotId);
    else regen(shotId, true, true);
  }

  // ic27 首尾帧衔接：卡片首帧/尾帧槽位（承接上一镜 / 手动上传 / 清空）
  const [frameBusy, setFrameBusy] = useState(''); // `${shotId}:${which}`
  const frameFileRef = useRef(null);
  const frameTargetRef = useRef(null); // { shotId, which }
  async function frameAction(shotId, body) {
    const key = shotId + ':' + (body.which || 'first');
    setFrameBusy(key);
    try {
      const updated = await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/first-frame', body);
      setShots((list) => list.map((x) => (x.id === shotId ? { ...x, ...updated, videos: x.videos } : x)));
      if (body.action === 'chain_prev') toast.success('已承接第' + (updated.chained?.prev_idx ?? '?') + '镜最后一帧作为本镜首帧');
      else if (body.action === 'set') toast.success(body.which === 'last' ? '已设置尾帧' : '已设置首帧');
      else if (body.action === 'link_state') toast.success('衔接状态已改：' + body.state);
      else if (body.action === 'lead_in') toast.success(body.value === 'on' ? '本镜开头承接上一镜末 22 帧（含声音）' : body.value === 'off' ? '本镜不承接上一镜' : '承接按默认规则：同场景、时间连续才接');
      else toast.success(body.which === 'last' ? '已清空尾帧' : '已清空首帧');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setFrameBusy('');
    }
  }
  function pickFrameFile(shotId, which) {
    frameTargetRef.current = { shotId, which };
    frameFileRef.current?.click();
  }
  async function onFrameFile(e) {
    const file = (e.target.files || [])[0];
    e.target.value = '';
    const target = frameTargetRef.current;
    if (!file || !target) return;
    try {
      const fd = new FormData();
      fd.append('file', file);
      const j = await uploadForm('/api/projects/' + projectId + '/media', fd);
      await frameAction(target.shotId, { action: 'set', which: target.which, path: j.path });
    } catch (err) {
      toast.error(err.message);
    }
  }

  // 勾选一条候选作为「导出用」：后端会同步 shots.video_path，导出/打包无需改链路。
  async function selectVideo(shotId, videoId) {
    if (!videoId || videoId === '__legacy__') return;
    try {
      const videos = await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/videos/' + videoId + '/select');
      const selected = videos.find((v) => v.selected) || videos[0] || null;
      setShots((list) => list.map((x) => (x.id === shotId ? { ...x, videos, video_path: selected?.video_path || x.video_path } : x)));
      // ic27：下一镜若承接本镜最后一帧，换选中候选后它的首帧就过期了 → 立即重拉状态并提示
      const followers = shots.filter((x) => x.first_frame_source === 'prev_shot' && x.first_frame_from_shot_id === shotId);
      if (followers.length) {
        toast.warn('第' + followers.map((x) => x.idx).join('、') + '镜的首帧承接自本镜，已过期：点该镜「重新承接」，或直接生成（出片前会自动重抽）');
        loadShots();
      }
    } catch (e) {
      toast.error(e.message);
    }
  }

  // 片头剪几帧：只记数，导出时剪，原片不动
  async function setTrim(shotId, videoId, frames) {
    try {
      const videos = await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/videos/' + videoId + '/trim', { frames });
      setShots((list) => list.map((x) => (x.id === shotId ? { ...x, videos } : x)));
      toast.success(frames ? '已记下：导出时片头剪 ' + frames + ' 帧' : '已取消片头剪帧');
    } catch (e) { toast.error(e.message); }
  }

  // 删除一条候选：后端会把 shots.video_path 改指向剩下的一条，删空则回到待生成。
  async function deleteVideo(shotId, videoId) {
    if (!(await toast.confirm('删除这条候选视频？删除后不可恢复。', { danger: true, confirmLabel: '删除' }))) return;
    try {
      const videos = await api.del('/api/projects/' + projectId + '/shots/' + shotId + '/videos/' + videoId);
      const selected = videos.find((v) => v.selected) || videos[0] || null;
      setShots((list) => list.map((x) => (x.id === shotId
        ? { ...x, videos, video_path: selected?.video_path || '', status: videos.length ? 'done' : 'pending' }
        : x)));
      toast.success('已删除候选');
      if (shots.some((x) => x.first_frame_source === 'prev_shot' && x.first_frame_from_shot_id === shotId)) loadShots();
    } catch (e) {
      toast.error(e.message);
    }
  }

  // 手动修改视频提示词：保存后可直接用这段提示词追加生成候选（不经 LLM 改写）。
  async function savePrompt(shotId, value, regenerate) {
    if (submitLockRef.current.has(shotId)) return;
    submitLockRef.current.add(shotId);
    setSavingEdit(shotId + ':prompt');
    try {
      const updated = await api.patch('/api/projects/' + projectId + '/shots/' + shotId, { video_prompt: value });
      setShots((list) => list.map((x) => (x.id === shotId ? { ...x, ...updated } : x)));
      setEditPrompt(null);
      toast.success('提示词已保存');
      if (regenerate) {
        const job = await api.post('/api/projects/' + projectId + '/shots/' + shotId + '/regenerate', { render: true, append: true });
        if (job && job.id) setLocalJobs((prev) => ({ ...prev, [shotId]: { job, at: Date.now() } }));
        setShots((list) => list.map((x) => (x.id === shotId ? { ...x, status: 'generating', error: '' } : x)));
        if (sceneGapText(job)) toast.warn(sceneGapText(job));
        toast.success('已提交生成候选');
        setTimeout(loadShots, 2000);
      }
    } catch (e) {
      toast.error(e.message);
    } finally {
      submitLockRef.current.delete(shotId);
      setSavingEdit('');
    }
  }

  // 手动修改视频时长（秒，1~15）：只改分镜时长，不触发生成。
  async function saveDuration(shotId, value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1 || n > 15) {
      toast.error('视频时长必须在 1~15 秒之间');
      return;
    }
    setSavingEdit(shotId + ':duration');
    try {
      const updated = await api.patch('/api/projects/' + projectId + '/shots/' + shotId, { duration: n });
      setShots((list) => list.map((x) => (x.id === shotId ? { ...x, ...updated } : x)));
      setEditDuration(null);
      toast.success('视频时长已保存');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSavingEdit('');
    }
  }

  // 单镜拆两镜（总导 12-11）：按子镜头时间轴在两刻交界处拆；原镜作废留片，两镜提示词清空交 IC 重写后再出片。
  async function splitShot(s) {
    const base = '/api/projects/' + projectId + '/shots/' + s.id + '/split';
    try {
      const pv = await api.get(base);
      const ans = window.prompt('第' + s.idx + '镜拆成两镜：在第几秒处拆？可选 ' + pv.points.join(' / ') + ' 秒', String(pv.at));
      if (ans == null) return;
      const p = await api.get(base + '?at=' + encodeURIComponent(ans.trim()));
      const ok = window.confirm('在 ' + p.at + ' 秒处拆：\n前一镜 ' + p.first.duration + ' 秒：' + (p.first.dialogue || p.first.visual).slice(0, 60)
        + '\n后一镜 ' + p.second.duration + ' 秒：' + (p.second.dialogue || p.second.visual).slice(0, 60)
        + '\n\n原镜作废（片子保留，可恢复），两镜提示词清空，要 IC 重写后再出片。确定拆？');
      if (!ok) return;
      const r = await api.post(base, { at: p.at });
      toast.success('已拆成第' + r.first.idx + '、' + r.second.idx + '镜，提示词待 IC 重写' + (r.next_needs_rerender ? '；第' + r.next_needs_rerender.idx + '镜首帧接原镜尾帧，要跟着重出' : ''));
      loadShots();
    } catch (e) { toast.error(e.message); }
  }

  // 手动插入一条自定义分镜：插到某一镜之前（后端会把该章后面的镜号整体后移一位）。
  function openInsert(before) {
    setNewShot({ scene_name: '', camera: '', visual: '', dialogue: '', duration: 5, video_prompt: '', mode: 'reference', scene_ids: [] });
    setNewFirstFrame(null);
    setNewLastFrame(null);
    setNewImagePath(null);
    setNewScenePicker(false);
    setInsertAt({ chapter: before.chapter || '', idx: before.idx });
  }

  // 上传首帧/尾帧图到项目媒体库，返回相对路径与文件名
  async function onNewFrame(e, which) {
    const file = (e.target.files || [])[0];
    e.target.value = '';
    if (!file) return;
    if (!projectId) {
      toast.error('项目初始化中，请稍候重试');
      return;
    }
    try {
      const fd = new FormData();
      fd.append('file', file);
      const j = await uploadForm('/api/projects/' + projectId + '/media', fd);
      if (which === 'first') setNewFirstFrame({ path: j.path, name: file.name });
      else setNewLastFrame({ path: j.path, name: file.name });
    } catch (err) {
      toast.error(err.message);
    }
  }

  // 上传图生视频参考图
  async function onNewImage(e) {
    const file = (e.target.files || [])[0];
    e.target.value = '';
    if (!file) return;
    if (!projectId) {
      toast.error('项目初始化中，请稍候重试');
      return;
    }
    try {
      const fd = new FormData();
      fd.append('file', file);
      const j = await uploadForm('/api/projects/' + projectId + '/media', fd);
      setNewImagePath({ path: j.path, name: file.name });
    } catch (err) {
      toast.error(err.message);
    }
  }

  // 图生视频：从素材库选择场景作为参考图
  function pickNewScene(assetId) {
    setNewShot((p) => ({ ...p, scene_ids: [assetId] }));
    setNewScenePicker(false);
  }

  async function createShot() {
    if (!insertAt) return;
    const sceneName = newShot.scene_name.trim();
    const visual = newShot.visual.trim();
    const videoPrompt = newShot.video_prompt.trim();
    const mode = newShot.mode || 'reference';
    if (mode === 'first_last') {
      if (!newFirstFrame || !newLastFrame) { toast.error('首尾帧模式必须上传首帧和尾帧两张图片'); return; }
    } else if (mode === 'image') {
      if (!newImagePath && !asArray(newShot.scene_ids).length) { toast.error('图生视频必须上传 1 张图片或从素材中选择 1 张图片'); return; }
    } else if (!sceneName && !visual) {
      toast.error('请至少填写场景名或画面描述');
      return;
    }
    setBusy('正在插入分镜…');
    try {
      const created = await api.post('/api/projects/' + projectId + '/shots?insert_at=' + insertAt.idx, {
        chapter: insertAt.chapter,
        scene_name: sceneName || '自定义镜头',
        camera: newShot.camera.trim(),
        visual,
        dialogue: newShot.dialogue.trim(),
        duration: Number(newShot.duration) || 5,
        // 新镜必须跟着项目分辨率/宽高比走：不显式给就留空（继承项目设置，生成时回退到 project）
        resolution: project?.video_resolution || '',
        aspect_ratio: project?.video_aspect_ratio || '',
        mode,
        ...(mode === 'first_last' ? { first_frame_path: newFirstFrame.path, last_frame_path: newLastFrame.path } : {}),
        ...(mode === 'image' ? {
          ...(newImagePath ? { reference_image_path: newImagePath.path } : {}),
          scene_ids: newShot.scene_ids || [],
        } : {}),
        ...(videoPrompt ? { video_prompt: videoPrompt } : {}),
      });
      // 没填视频提示词 → 交给 Agent 按 h3-prompt-writing 技能生成（不渲染，只写提示词）。
      // 分镜已经插入成功，这一提交失败只提示、不回滚，别让用户以为插入也失败了。
      let promptJobQueued = false;
      if (!videoPrompt && created?.id && mode !== 'first_last') {
        try {
          const job = await api.post('/api/projects/' + projectId + '/shots/' + created.id + '/regenerate', { render: false, skill: true });
          if (job && job.id) setLocalJobs((prev) => ({ ...prev, [created.id]: { job, at: Date.now() } }));
          promptJobQueued = true;
        } catch (e) {
          toast.warn('分镜已插入，但提交 Agent 生成提示词失败：' + e.message + '（可稍后点「生成候选」，或在提示词里手写）');
        }
      }
      setInsertAt(null);
      if (videoPrompt) toast.success('已插入分镜');
      else if (promptJobQueued) toast.success('已插入分镜，正在由 Agent 生成视频提示词');
      await loadShots();
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function deleteShot(shot) {
    const label = '#' + String(shot.idx).padStart(2, '0') + '（' + (shot.scene_name || '未命名镜头') + '）';
    if (!(await toast.confirm('删除分镜 ' + label + '？该镜的候选视频记录会一起删除，且无法恢复。', { danger: true, confirmLabel: '删除' }))) return;
    setDeletingShot(shot.id);
    try {
      await api.del('/api/projects/' + projectId + '/shots/' + shot.id);
      setShots((list) => list.filter((x) => x.id !== shot.id));
      toast.success('已删除分镜');
      await loadShots();
      onRefresh && onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setDeletingShot('');
    }
  }

  async function exportChapter() {
    setBusy('正在导出本章成片…');
    try {
      // 导出异步（总导 12-13）：先拿任务号，轮询任务行到完成再下载，页面不再挂着一个 8–12 分钟的请求
      const r = await api.post('/api/projects/' + projectId + '/export', { chapter: chapterTitle, async: true });
      if (r.job_id) {
        for (;;) {
          await new Promise((ok) => setTimeout(ok, 5000));
          const j = await api.get('/api/projects/' + projectId + '/jobs/' + r.job_id);
          if (j.status === 'done') break;
          if (j.status === 'failed' || j.status === 'cancelled') throw new Error('导出失败：' + (j.error || j.detail || j.status));
          setBusy('正在导出本章成片…' + (j.phase ? '（' + j.phase + (j.detail ? '：' + String(j.detail).slice(0, 40) : '') + '）' : ''));
        }
      }
      const url = fileUrl(projectId, r.export_path);
      const a = document.createElement('a');
      a.href = url;
      a.download = (r.export_path || '').split('/').pop() || 'chapter.mp4';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast.success('导出成功，已开始下载。成片可到「成片」页预览和下载。');
      onRefresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function zipShots() {
    setZipping(true);
    setBusy('正在打包视频片段…');
    try {
      const url = withSession('/api/projects/' + projectId + '/shots/zip' + (chapterTitle ? '?chapter=' + encodeURIComponent(chapterTitle) : ''));
      const res = await fetch(url);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || 'HTTP ' + res.status);
      }
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      let name = '视频片段.zip';
      const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
      const plain = /filename="?([^";]+)"?/i.exec(cd);
      if (star) name = decodeURIComponent(star[1]);
      else if (plain) name = plain[1];
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      toast.error('打包失败：' + e.message);
    } finally {
      setZipping(false);
      setBusy(null);
    }
  }

  function openMaterial(shotId, category, mode, replaceAssetId) {
    setMaterialPicker({ shotId, category, mode, replaceAssetId });
  }

  async function applyMaterial(assetId) {
    const p = materialPicker;
    if (!p) return;
    const shot = shots.find((s) => s.id === p.shotId);
    const field = MATERIAL_FIELD[p.category];
    if (!shot || !field) return;
    const cur = asArray(shot[field]);
    let next;
    if (p.mode === 'replace' && p.replaceAssetId) next = cur.map((id) => (id === p.replaceAssetId ? assetId : id));
    else next = cur.includes(assetId) ? cur : [...cur, assetId];
    setMaterialPicker(null);
    setBusy('正在更新素材…');
    try {
      await api.patch('/api/projects/' + projectId + '/shots/' + p.shotId, { [field]: next });
      toast.success('素材已更新');
      load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function removeMaterial(shotId, category, assetId) {
    const shot = shots.find((s) => s.id === shotId);
    const field = MATERIAL_FIELD[category];
    if (!shot || !field) return;
    const next = asArray(shot[field]).filter((id) => id !== assetId);
    setBusy('正在移除素材…');
    try {
      await api.patch('/api/projects/' + projectId + '/shots/' + shotId, { [field]: next });
      toast.success('素材已移除');
      load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Review"
        title="分镜审查"
        description="逐镜检查画面、台词与参考素材；确认无误后再生成视频，避免返工。"
        actions={
          canGenerate || canExport ? (
            <>
              {canExport && features.buttons?.export !== false ? (
                <CostButton
                  variant="primary"
                  size="md"
                  disabled={!shown.length}
                  onClick={exportChapter}
                >
                  <Download size={13} /> 导出本章成片
                </CostButton>
              ) : null}
              {canExport && features.buttons?.export !== false ? (
                <Button variant="secondary" size="md" disabled={!doneShots.length || zipping} onClick={zipShots}>
                  <Package size={13} /> {zipping ? '打包中…' : '打包片段'}
                </Button>
              ) : null}
            </>
          ) : null
        }
      />

      <div className="panel flex flex-wrap items-center gap-3 px-3 py-2.5">
        <span className="text-[11px] text-[var(--fg-3)]">章节</span>
        <ChapterPicker chapters={chapters} value={cursorId} onChange={(v) => onCursorChange(v)} />
        <span className="ml-auto flex items-center gap-2 text-[11px] text-[var(--fg-3)]">
          <Badge tone="neutral">共 {shown.length} 镜</Badge>
          <Badge tone={doneShots.length ? 'success' : 'neutral'}>完成 {doneShots.length}</Badge>
          {running ? (
            <Badge tone="accent" dot>
              {activeChapterJob ? '生成中 · ' + (activeChapterJob.phase || '准备中') : '生成中'}
            </Badge>
          ) : null}
        </span>
      </div>

      {activeChapterJob ? (
        <div className="mt-3 rounded-lg border border-[color-mix(in_srgb,var(--accent)_25%,transparent)] bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] px-3 py-2 text-[11px] leading-relaxed text-[var(--fg-3)]">
          本章任务运行中：<b className="text-[var(--fg-2)]">{activeChapterJob.phase || '准备中'}</b>。
          分镜视频会随任务自动推进；运行期间单镜生成/改写按钮已锁定，避免同一镜重复提交。
        </div>
      ) : null}

      {dupLines(shown.map((s) => s.duplicate).filter(Boolean)).length ? (
        <div className="mt-3 rounded-lg border border-[var(--line)] px-3 py-2 text-[11px] leading-relaxed text-[var(--fg-3)]">
          成片验收提醒（不影响出片和导出）：{dupLines(shown.map((s) => s.duplicate).filter(Boolean)).join('；')}
        </div>
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="panel p-4">
              <div className="skeleton h-4 w-40 rounded" />
              <div className="mt-3 grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
                <div className="skeleton aspect-video rounded-xl" />
                <div className="flex flex-col gap-2">
                  <div className="skeleton h-3 w-2/3 rounded" />
                  <div className="skeleton h-3 w-1/2 rounded" />
                  <div className="skeleton h-3 w-3/5 rounded" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : shown.length ? (
        <div className="flex flex-col gap-3">
          {shown.map((s, si) => {
            const chars = charsOf(s);
            const scenes = scenesOf(s);
            const props = propsOf(s);
            const costumes = costumesOf(s);
            const ages = agesOf(s);
            const audios = audiosOf(s);
            // 同一角色只显示一张图：挂了服装/年龄变体时，变体图就是实际提交给模型的角色参考图
            //（后端 assembleShotReferences 也是服装 > 年龄 > 角色原图），再显示角色原图会让
            // 同一个人物在「参考素材」里出现两次。服装优先于年龄，两者同挂时只显示服装。
            const costumeCharIds = new Set(costumes.map((a) => a.parent_id).filter(Boolean));
            const ageCharIds = new Set(ages.map((a) => a.parent_id).filter(Boolean));
            const shownChars = chars.filter((c) => !costumeCharIds.has(c.id) && !ageCharIds.has(c.id));
            const shownAges = ages.filter((a) => !costumeCharIds.has(a.parent_id));
            const speakers = dialogueSpeakers(s.dialogue);
            const speakingChars = chars.filter((c) => speakers.some((sp) => nameMatches(sp, c.name)));
            const voices = speakingChars.filter((c) => c.voice_ref).map((c) => ({ name: c.name, voice_ref: c.voice_ref }));
            const job = activeJobFor(s.id);
            const chapterJob = chapterJobFor(s);
            const shotBlocked = !!job || !!chapterJob;
            const candidates = candidatesOf(s);
            const selected = selectedOf(s);
            return (
              <Fragment key={s.id}>
                {si > 0 ? (
                  <div className="group/ins relative flex h-6 items-center justify-center">
                    <span className="absolute inset-x-0 top-1/2 h-px bg-[var(--line)]" aria-hidden="true" />
                    <button
                      type="button"
                      disabled={running || !canEdit}
                      title={running ? '任务运行中，暂不能插入分镜' : '在此处插入一条自定义分镜'}
                      className="relative z-10 inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--panel-2)] px-2.5 py-0.5 text-[10.5px] text-[var(--fg-4)] transition-colors hover:border-[color-mix(in_srgb,var(--accent)_45%,transparent)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
                      onClick={() => openInsert(s)}
                    >
                      <Plus size={11} /> 在此插入分镜
                    </button>
                  </div>
                ) : null}
                <article
                  className="panel relative overflow-hidden"
                  // 参考图很多（每镜 10+ 张）时，整页一次性布局/绘制会卡；
                  // 让浏览器跳过屏幕外卡片的渲染，滚动到附近再算。
                  style={{ contentVisibility: 'auto', containIntrinsicSize: '520px' }}
                >
                {submitting === s.id ? (
                  <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/45 backdrop-blur-[1px]">
                    <span className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/70 px-3 py-1.5 text-[11px] text-white/90">
                      <Spinner size={12} /> 提交中…
                    </span>
                  </div>
                ) : null}
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-7 min-w-[34px] items-center justify-center rounded-md border border-[var(--line)] bg-white/[0.03] px-1.5 font-mono text-[10.5px] text-[var(--fg-3)]">
                      #{String(s.idx).padStart(2, '0')}
                    </span>
                    <h3 className="m-0 truncate text-[13.5px] font-medium text-[var(--fg)]">{s.scene_name || '未命名镜头'}</h3>
                    <StatusPill status={s.status}>{STATUS_TEXT[s.status] || s.status}</StatusPill>
                    <Badge tone="accent">{modeLabelOf(s)}</Badge>
                    {s.chapter ? <Badge tone="neutral">{s.chapter}</Badge> : null}
                    {s.duplicate ? <Badge tone={s.duplicate.kind === 'clothes' ? 'neutral' : 'danger'}>{dupLabel(s.duplicate)}</Badge> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-[var(--fg-4)]">
                    {editDuration?.shotId === s.id ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Clock size={11} className="opacity-70" />
                        <input
                          type="number"
                          min={1}
                          max={15}
                          step={0.5}
                          autoFocus
                          value={editDuration.value}
                          onChange={(e) => setEditDuration({ shotId: s.id, value: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') saveDuration(s.id, editDuration.value);
                            if (e.key === 'Escape') setEditDuration(null);
                          }}
                          className="h-6 w-14 rounded-md border border-[var(--line-strong)] bg-white/[0.04] px-1.5 font-mono text-[10.5px] text-[var(--fg)] focus:border-[color-mix(in_srgb,var(--accent)_55%,transparent)] focus:outline-none"
                        />
                        <span>s</span>
                        <button
                          type="button"
                          disabled={savingEdit === s.id + ':duration'}
                          className="text-[10.5px] text-[var(--accent)] transition-colors hover:underline disabled:opacity-50"
                          onClick={() => saveDuration(s.id, editDuration.value)}
                        >
                          {savingEdit === s.id + ':duration' ? '保存中…' : '保存'}
                        </button>
                        <button type="button" className="text-[10.5px] text-[var(--fg-3)] transition-colors hover:text-[var(--fg)]" onClick={() => setEditDuration(null)}>
                          取消
                        </button>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <Clock size={11} className="opacity-70" />
                        {s.duration}s
                        {!running && canEdit ? (
                          <button
                            type="button"
                            title="修改视频时长"
                            aria-label="修改视频时长"
                            className="ml-0.5 rounded p-0.5 text-[var(--fg-4)] transition-colors hover:text-[var(--accent)]"
                            onClick={() => setEditDuration({ shotId: s.id, value: String(s.duration ?? 5) })}
                          >
                            <Pencil size={10} />
                          </button>
                        ) : null}
                      </span>
                    )}
                    <ResolutionMeta resolution={s.resolution || project?.video_resolution || '480P'} width={project?.video_width} height={project?.video_height} />
                    <RatioMeta ratio={s.aspect_ratio || project?.video_aspect_ratio || '16:9'} />
                    {s.seed ? (
                      <span className="inline-flex items-center gap-1">
                        <Hash size={11} className="opacity-70" />
                        {s.seed}
                      </span>
                    ) : null}
                    {canEdit && features.buttons?.delete !== false ? (
                      <button
                        type="button"
                        title={running ? '任务运行中，暂不能删除分镜' : '删除此分镜'}
                        aria-label="删除分镜"
                        disabled={running || deletingShot === s.id}
                        className="ml-0.5 rounded p-1 text-[var(--fg-4)] transition-colors hover:bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] hover:text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-40"
                        onClick={() => deleteShot(s)}
                      >
                        {deletingShot === s.id ? <Spinner size={11} /> : <X size={12} />}
                      </button>
                    ) : null}
                  </div>
                </header>
                {s.duplicate ? (
                  <p className="m-0 px-4 pt-3 text-[11px] leading-relaxed text-[var(--fg-3)]">成片验收 · {dupLabel(s.duplicate)}：{s.duplicate.note}</p>
                ) : null}

                <div className="grid gap-4 p-4 lg:grid-cols-[340px_minmax(0,1fr)]">
                  <div className="flex flex-col gap-2">
                    {/* 播放器画幅跟随该镜头的实际比例（9:16 / 16:9 / 1:1 等）：
                        固定成 aspect-video + object-cover 会把竖屏视频上下裁掉。 */}
                    <div
                      className="media-frame flex items-center justify-center"
                      style={{ aspectRatio: String(s.aspect_ratio || project?.video_aspect_ratio || '16:9').replace(':', ' / '), maxHeight: '72vh' }}
                    >
                      {selected?.video_path || s.video_path ? (
                        <video className="h-full w-full object-contain" src={fileUrl(projectId, selected?.video_path || s.video_path)} controls preload="metadata" />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 text-[var(--fg-4)]">
                          <Film size={22} />
                          <span className="text-[10.5px]">
                            {job
                              ? (job.status === 'queued' ? '排队中…' : '正在生成视频…')
                              : chapterJob
                                ? '本章生成中（' + (chapterJob.phase || '准备中') + '），本镜视频尚未开始'
                                : s.status === 'generating'
                                  ? '上次生成已中断'
                                  : '尚未生成视频'}
                          </span>
                          {canGenerate && features.buttons?.generate !== false && !shotBlocked ? (
                            <CostButton
                              variant="secondary"
                              size="sm"
                              disabled={submitting === s.id}
                              onClick={() => onRegen(s.id)}
                            >
                              <Play size={12} /> {submitting === s.id ? '提交中…' : s.status === 'generating' ? '继续生成' : '生成此镜'}
                            </CostButton>
                          ) : null}
                        </div>
                      )}
                    </div>
                    {candidates.length ? (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10.5px] text-[var(--fg-4)]">候选视频 · 勾选用于导出</span>
                          <span className="font-mono text-[10px] text-[var(--fg-4)]">{candidates.length} 条</span>
                        </div>
                        <div className="flex gap-1.5 overflow-x-auto pb-1">
                          {candidates.map((v, i) => {
                            const active = !!v.selected || selected?.id === v.id;
                            return (
                              <div key={v.id} className="relative shrink-0">
                                <button
                                  type="button"
                                  disabled={v.id === '__legacy__' || shotBlocked}
                                  onClick={() => selectVideo(s.id, v.id)}
                                  className={
                                    'flex w-full flex-col gap-0.5 rounded-lg border py-1.5 pl-2.5 pr-6 text-left transition-colors '
                                    + (active
                                      ? 'border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--accent)_8%,transparent)] text-[var(--accent)]'
                                      : 'border-[var(--line)] bg-white/[0.02] text-[var(--fg-3)] hover:border-[var(--line-strong)] hover:text-[var(--fg-2)]')
                                  }
                                >
                                  <span className="text-[11px] font-medium">候选 {i + 1}</span>
                                  <span className="font-mono text-[9.5px] opacity-70">{v.seed ? 'seed ' + v.seed : '—'}</span>
                                </button>
                                {/* 老数据只有 shots.video_path、没有候选行（__legacy__），没有可删的记录 */}
                                {v.id !== '__legacy__' && canEdit && !shotBlocked ? (
                                  <button
                                    type="button"
                                    title="删除这条候选"
                                    aria-label="删除这条候选"
                                    className="absolute right-1 top-1 rounded p-0.5 text-[var(--fg-4)] transition-colors hover:bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] hover:text-[var(--danger)]"
                                    onClick={() => deleteVideo(s.id, v.id)}
                                  >
                                    <X size={11} />
                                  </button>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                        {selected && selected.id && selected.id !== '__legacy__' ? (
                          <label className="flex items-center gap-1.5 text-[10.5px] text-[var(--fg-4)]" title="从第一帧起剪掉几帧（24 帧＝1 秒），导出时剪，原片不动；剪到第一句台词之前为止">
                            选用片片头剪
                            <input
                              key={selected.id + ':' + (selected.trim_head_frames || 0)}
                              type="number" min={0} max={72} step={1} disabled={!canEdit}
                              defaultValue={selected.trim_head_frames || 0}
                              onBlur={(e) => { const n = Math.trunc(Number(e.target.value) || 0); if (n !== (selected.trim_head_frames || 0)) setTrim(s.id, selected.id, n); }}
                              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                              className="h-6 w-14 rounded-md border border-[var(--line-strong)] bg-white/[0.04] px-1.5 font-mono text-[10.5px] text-[var(--fg)] focus:border-[color-mix(in_srgb,var(--accent)_55%,transparent)] focus:outline-none"
                            />
                            帧
                          </label>
                        ) : null}
                      </div>
                    ) : null}
                    {s.error ? (
                      <p className="m-0 rounded-lg border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--danger)]">
                        {s.error}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex min-w-0 flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="section-label">参考素材</span>
                      {!running && canEdit && features.buttons?.upload !== false && s.mode !== 'first_last' ? (
                        <div className="flex flex-wrap gap-1">
                          {[
                            ['character', '角色'],
                            ['scene', '场景'],
                            ['prop', '道具'],
                            ['costume', '服装'],
                            ['age', '年龄'],
                            ['audio', '音频'],
                          ]
                            .filter(([k]) => features.assetCategories?.[k] !== false)
                            .map(([k, label]) => (
                            <button
                              key={k}
                              type="button"
                              onClick={() => openMaterial(s.id, k, 'add')}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] bg-white/[0.02] px-2 py-1 text-[10.5px] text-[var(--fg-3)] transition-colors hover:border-[var(--line-strong)] hover:text-[var(--fg-2)]"
                            >
                              <AssetCategoryIcon category={k} size={10} />
                              {label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    {s.mode === 'first_last' ? (
                      <div className="flex flex-wrap gap-2">
                        {s.first_frame_path ? (
                          <div className="flex w-[72px] flex-col gap-1">
                            <div className="h-[64px] w-[64px] cursor-zoom-in overflow-hidden rounded-lg border border-[var(--line)] bg-black/30">
                              <img src={fileUrl(projectId, s.first_frame_path)} alt="首帧" loading="lazy" className="h-full w-full object-cover" />
                            </div>
                            <span className="truncate text-[9.5px] leading-tight text-[var(--fg-3)]">首帧</span>
                          </div>
                        ) : null}
                        {s.last_frame_path ? (
                          <div className="flex w-[72px] flex-col gap-1">
                            <div className="h-[64px] w-[64px] cursor-zoom-in overflow-hidden rounded-lg border border-[var(--line)] bg-black/30">
                              <img src={fileUrl(projectId, s.last_frame_path)} alt="尾帧" loading="lazy" className="h-full w-full object-cover" />
                            </div>
                            <span className="truncate text-[9.5px] leading-tight text-[var(--fg-3)]">尾帧</span>
                          </div>
                        ) : null}
                        {!s.first_frame_path && !s.last_frame_path ? (
                          <span className="text-[11.5px] text-[var(--fg-4)]">（未上传首尾帧图）</span>
                        ) : null}
                      </div>
                    ) : s.mode === 'image' && s.reference_image_path ? (
                      <div className="flex flex-wrap gap-2">
                        <div className="flex w-[72px] flex-col gap-1">
                          <div className="h-[64px] w-[64px] cursor-zoom-in overflow-hidden rounded-lg border border-[var(--line)] bg-black/30">
                            <img src={fileUrl(projectId, s.reference_image_path)} alt="参考图" loading="lazy" className="h-full w-full object-cover" />
                          </div>
                          <span className="truncate text-[9.5px] leading-tight text-[var(--fg-3)]">参考图</span>
                        </div>
                      </div>
                    ) : chars.length || scenes.length || props.length || costumes.length || ages.length || voices.length || audios.length ? (
                      <div className="flex flex-wrap gap-2">
                        {shownChars.map((a) => (
                          <RefThumb key={a.id} projectId={projectId} a={a} onPreview={setPreview} onReplace={!running && canEdit && features.buttons?.upload !== false ? () => openMaterial(s.id, 'character', 'replace', a.id) : null} onRemove={!running && canEdit && features.buttons?.upload !== false ? () => removeMaterial(s.id, 'character', a.id) : null} />
                        ))}
                        {scenes.map((a) => (
                          <RefThumb key={a.id} projectId={projectId} a={a} onPreview={setPreview} onReplace={!running && canEdit && features.buttons?.upload !== false ? () => openMaterial(s.id, 'scene', 'replace', a.id) : null} onRemove={!running && canEdit && features.buttons?.upload !== false ? () => removeMaterial(s.id, 'scene', a.id) : null} />
                        ))}
                        {props.map((a) => (
                          <RefThumb key={a.id} projectId={projectId} a={a} onPreview={setPreview} onReplace={!running && canEdit && features.buttons?.upload !== false ? () => openMaterial(s.id, 'prop', 'replace', a.id) : null} onRemove={!running && canEdit && features.buttons?.upload !== false ? () => removeMaterial(s.id, 'prop', a.id) : null} />
                        ))}
                        {costumes.map((a) => (
                          <RefThumb key={a.id} projectId={projectId} a={a} onPreview={setPreview} onReplace={!running && canEdit && features.buttons?.upload !== false ? () => openMaterial(s.id, 'costume', 'replace', a.id) : null} onRemove={!running && canEdit && features.buttons?.upload !== false ? () => removeMaterial(s.id, 'costume', a.id) : null} />
                        ))}
                        {shownAges.map((a) => (
                          <RefThumb key={a.id} projectId={projectId} a={a} onPreview={setPreview} onReplace={!running && canEdit && features.buttons?.upload !== false ? () => openMaterial(s.id, 'age', 'replace', a.id) : null} onRemove={!running && canEdit && features.buttons?.upload !== false ? () => removeMaterial(s.id, 'age', a.id) : null} />
                        ))}
                        {voices.map((v, i) => (
                          <div key={'voice_' + i} className="flex w-[150px] flex-col gap-1 rounded-lg border border-[var(--line)] bg-white/[0.02] p-1.5">
                            <audio controls src={fileUrl(projectId, v.voice_ref)} className="h-8 w-full" />
                            <span className="truncate text-[10px] text-[var(--fg-3)]">音色 · {v.name}</span>
                          </div>
                        ))}
                        {audios.map((a) => (
                          <div key={a.id} className="flex w-[150px] flex-col gap-1 rounded-lg border border-[var(--line)] bg-white/[0.02] p-1.5">
                            {a.audio_path || a.voice_ref ? (
                              <audio controls src={fileUrl(projectId, a.audio_path || a.voice_ref)} className="h-8 w-full" />
                            ) : (
                              <span className="py-2 text-[10px] text-[var(--fg-4)]">（无音频文件）</span>
                            )}
                            <span className="flex items-center justify-between gap-1">
                              <span className="truncate text-[10px] text-[var(--fg-3)]">{a.name}</span>
                              {!running && canEdit && features.buttons?.upload !== false ? (
                                <span className="flex shrink-0 gap-0.5">
                                  <button type="button" className="rounded px-1 text-[10px] text-[var(--fg-3)] hover:text-[var(--fg)]" onClick={() => openMaterial(s.id, 'audio', 'replace', a.id)}>
                                    替换
                                  </button>
                                  <button type="button" className="rounded px-1 text-[10px] text-[var(--fg-3)] hover:text-[var(--danger)]" onClick={() => removeMaterial(s.id, 'audio', a.id)}>
                                    ×
                                  </button>
                                </span>
                              ) : null}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="text-[11.5px] text-[var(--fg-4)]">（无参考素材，Agent 会按文本推断）</span>
                    )}

                    {s.mode !== 'first_last' ? (
                      <FrameSlots
                        s={s}
                        projectId={projectId}
                        isFirstInChapter={!shown.slice(0, si).some((x) => (x.chapter || '') === (s.chapter || ''))}
                        editable={!running && canEdit && !shotBlocked && s.status !== 'generating'}
                        busy={frameBusy}
                        onChain={() => frameAction(s.id, { action: 'chain_prev' })}
                        onUpload={(which) => pickFrameFile(s.id, which)}
                        onClear={(which) => frameAction(s.id, { action: 'clear', which })}
                        onLeadIn={(value) => frameAction(s.id, { action: 'lead_in', value })}
                        onLink={(state, reason) => frameAction(s.id, { action: 'link_state', state, reason })}
                        onPreview={setPreview}
                      />
                    ) : null}

                    <details className="group rounded-xl border border-[var(--line)] bg-white/[0.015]">
                      <summary className="flex cursor-pointer items-center justify-between px-3 py-2 text-[11.5px] text-[var(--fg-3)] transition-colors hover:text-[var(--fg-2)]">
                        提示词 & 分镜脚本
                        <ChevronDown size={13} className="transition-transform group-open:rotate-180" />
                      </summary>
                      <div className="flex flex-col gap-2 border-t border-[var(--line)] px-3 py-2.5 text-[11.5px] leading-relaxed text-[var(--fg-2)]">
                        {s.camera ? <Detail label="镜头" value={s.camera} /> : null}
                        {s.visual ? <Detail label="画面" value={s.visual} /> : null}
                        {s.dialogue ? <Detail label="台词" value={s.dialogue} /> : null}
                        {s.narration ? <Detail label="旁白" value={s.narration} /> : null}
                        {s.sub_shots ? <Detail label="子镜头" value={s.sub_shots} pre /> : null}
                        {s.sub_shots && !running && canEdit ? <div className="flex justify-end"><button type="button" className="rounded px-1 text-[10.5px] text-[var(--accent)] transition-colors hover:underline" onClick={() => splitShot(s)}>拆成两镜</button></div> : null}
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[var(--fg-4)]">视频提示词</span>
                            <button type="button" className="ml-auto rounded px-1 text-[10.5px] text-[var(--accent)] transition-colors hover:underline" onClick={() => setHistoryShot(s)}>历史稿</button>
                            {!running && canEdit && editPrompt?.shotId !== s.id ? (
                              <button
                                type="button"
                                className="rounded px-1 text-[10.5px] text-[var(--accent)] transition-colors hover:underline"
                                onClick={() => setEditPrompt({ shotId: s.id, value: s.video_prompt || '' })}
                              >
                                编辑
                              </button>
                            ) : null}
                          </div>
                          {editPrompt?.shotId === s.id ? (
                            <div className="mt-1 flex flex-col gap-2">
                              <Textarea
                                rows={8}
                                autoFocus
                                value={editPrompt.value}
                                onChange={(e) => setEditPrompt({ shotId: s.id, value: e.target.value })}
                                placeholder="填写要提交给 ComfyUI 的视频提示词"
                                className="min-h-[160px] font-mono text-[11px] leading-relaxed"
                              />
                              <div className="flex flex-wrap items-center gap-2">
                                <Button variant="primary" size="sm" disabled={!!savingEdit} onClick={() => savePrompt(s.id, editPrompt.value, true)}>
                                  <Wand2 size={12} /> {savingEdit === s.id + ':prompt' ? '保存中…' : '保存并生成候选'}
                                </Button>
                                <Button variant="secondary" size="sm" disabled={!!savingEdit} onClick={() => savePrompt(s.id, editPrompt.value, false)}>
                                  仅保存
                                </Button>
                                <Button variant="ghost" size="sm" onClick={() => setEditPrompt(null)}>
                                  取消
                                </Button>
                              </div>
                              <p className="m-0 text-[10.5px] leading-relaxed text-[var(--fg-4)]">
                                保存后直接用这段提示词追加一条候选视频，不再经过 LLM 改写。
                              </p>
                            </div>
                          ) : (
                            s.video_prompt ? <div className="mt-1 text-[11px]"><LongText readOnly value={s.video_prompt} defaultMode="plain" /></div> : <pre className="logbox mt-1 max-h-[200px] whitespace-pre-wrap text-[11px]">（未生成）</pre>
                          )}
                        </div>
                        {s.prompt_id ? <span className="font-mono text-[10px] text-[var(--fg-4)]">ComfyUI prompt_id: {s.prompt_id}</span> : null}
                      </div>
                    </details>
                  </div>
                </div>

                {!canGenerate || features.buttons?.generate === false ? null : (
                  <footer className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] px-4 py-3">
                    <Input
                      value={feedback[s.id] || ''}
                      onChange={(e) => setFeedback({ ...feedback, [s.id]: e.target.value })}
                      placeholder={s.video_path ? '反馈（可选）：如「镜头拉近 / 让人物微笑」' : '可留空直接生成此镜视频；填写后先由 LLM 改写提示词'}
                      className="h-9 min-w-[220px] flex-1 text-[12.5px]"
                    />
                    <CostButton
                      variant="ghost"
                      size="sm"
                      disabled={shotBlocked || submitting === s.id || !(feedback[s.id] || '').trim()}
                      title={chapterJob ? '本章任务运行中，暂不能单独改写本镜' : '只让 LLM 按反馈改写提示词，不生成视频'}
                      onClick={() => regen(s.id, false)}
                    >
                      <Wand2 size={12} /> 仅改写提示词
                    </CostButton>
                    <CostButton
                      variant="ghost"
                      size="sm"
                      disabled={shotBlocked || submitting === s.id}
                      title="不带反馈和审片意见，按现行规则书重写这一镜的提示词，再出一条候选、跑成片验收（有审片意见的只拿来核对毛病还在不在）"
                      onClick={() => ruleRewrite(s)}
                    >
                      <Wand2 size={12} /> 按现行规则重写并出片
                    </CostButton>
                    <CostButton
                      variant={candidates.length ? 'secondary' : 'primary'}
                      size="sm"
                      disabled={shotBlocked || submitting === s.id}
                      title="每次生成一条新候选并保留已有候选；可在左侧勾选导出用、或删除不满意的候选"
                      onClick={() => onRegen(s.id)}
                    >
                      {submitting === s.id ? (
                        '提交中…'
                      ) : job ? (
                        job.status === 'queued' ? (
                          '排队中…'
                        ) : (
                          '生成中…'
                        )
                      ) : chapterJob ? (
                        '本章生成中…'
                      ) : (
                        <>
                          <Plus size={12} /> 生成候选
                        </>
                      )}
                    </CostButton>
                  </footer>
                )}
                </article>
              </Fragment>
            );
          })}
        </div>
      ) : (
        <div className="panel">
          <EmptyState
            icon={Clapperboard}
            title="暂无分镜"
            description="先生成章节与素材；分镜会按章节拆分，并在这里逐镜审查。"
          />
        </div>
      )}

      <input ref={frameFileRef} type="file" accept="image/*" className="hidden" onChange={onFrameFile} />

      <ImageLightbox
        open={!!preview}
        onOpenChange={(o) => !o && setPreview(null)}
        src={preview ? fileUrl(projectId, preview.image_path) : null}
        title={preview?.name}
        subtitle={preview?.category}
      />

      <Modal
        open={!!ask}
        onOpenChange={(o) => !o && setAsk(null)}
        title="检测到反馈，需要 LLM 改写提示词"
        size="md"
        footer={
          <>
            <Button variant="ghost" size="md" onClick={() => setAsk(null)}>
              取消
            </Button>
            <Button
              variant="secondary"
              size="md"
              onClick={() => {
                const id = ask;
                setAsk(null);
                regen(id, false);
              }}
            >
              只改写，不渲染
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                const id = ask;
                setAsk(null);
                regen(id, true, true);
              }}
            >
              改写后生成候选
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="rounded-xl border border-[var(--line)] bg-white/[0.02] p-3 text-[12px] leading-relaxed text-[var(--fg-2)]">
            <span className="text-[var(--fg-4)]">反馈：</span>
            {ask ? feedback[ask] || '' : ''}
          </div>
          <p className="m-0 text-[12.5px] leading-relaxed text-[var(--fg-3)]">LLM 改写完成后，是否继续生成一条候选视频（追加，保留已有候选）？</p>
        </div>
      </Modal>

      <PromptHistory projectId={projectId} shot={historyShot} canRestore={canEdit && !running} onClose={() => setHistoryShot(null)} onRestored={(n) => setShots((list) => list.map((x) => (x.id === n.id ? { ...x, ...n } : x)))} />
      <Modal
        open={!!insertAt}
        onOpenChange={(o) => !o && setInsertAt(null)}
        title={'在第 ' + (insertAt?.idx ?? '') + ' 镜之前插入分镜'}
        description={insertAt ? (insertAt.chapter || '当前章节') + ' · 新镜占用该镜号，后面的镜号自动顺延一位' : ''}
        size="lg"
        footer={
          <>
            <Button variant="ghost" size="md" onClick={() => setInsertAt(null)}>
              取消
            </Button>
            <Button variant="primary" size="md" loading={!!busy} disabled={!!busy} onClick={createShot}>
              <Plus size={13} /> 插入分镜
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[var(--fg-3)]">视频类型</span>
            <Select
              value={newShot.mode || 'reference'}
              onChange={(v) => setNewShot({ ...newShot, mode: v })}
              items={SHOT_MODE_OPTIONS}
              className="w-full"
              size="sm"
            />
          </label>
          {newShot.mode === 'first_last' ? (
            <>
              <p className="m-0 rounded-lg border border-[color-mix(in_srgb,var(--accent)_25%,transparent)] bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--fg-3)]">
                首尾帧：需上传首帧 + 尾帧两张图片（视频提示词可选）。
              </p>
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant={newFirstFrame ? 'secondary' : 'primary'} size="sm" onClick={() => newFirstRef.current && newFirstRef.current.click()}>
                    <Plus size={12} /> {newFirstFrame ? '更换首帧图' : '上传首帧图（必填）'}
                  </Button>
                  <Button variant={newLastFrame ? 'secondary' : 'primary'} size="sm" onClick={() => newLastRef.current && newLastRef.current.click()}>
                    <Plus size={12} /> {newLastFrame ? '更换尾帧图' : '上传尾帧图（必填）'}
                  </Button>
                </div>
                <input ref={newFirstRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => onNewFrame(e, 'first')} />
                <input ref={newLastRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => onNewFrame(e, 'last')} />
                {(newFirstFrame || newLastFrame) ? (
                  <div className="flex flex-wrap gap-2">
                    {newFirstFrame ? (
                      <div className="flex w-[96px] flex-col gap-1">
                        <div className="h-[64px] w-full overflow-hidden rounded-lg border border-[var(--line)] bg-black/30">
                          <img src={fileUrl(projectId, newFirstFrame.path)} alt="首帧预览" className="h-full w-full object-cover" />
                        </div>
                        <span className="truncate text-[9.5px] leading-tight text-[var(--fg-3)]">首帧</span>
                      </div>
                    ) : null}
                    {newLastFrame ? (
                      <div className="flex w-[96px] flex-col gap-1">
                        <div className="h-[64px] w-full overflow-hidden rounded-lg border border-[var(--line)] bg-black/30">
                          <img src={fileUrl(projectId, newLastFrame.path)} alt="尾帧预览" className="h-full w-full object-cover" />
                        </div>
                        <span className="truncate text-[9.5px] leading-tight text-[var(--fg-3)]">尾帧</span>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
          {newShot.mode === 'image' ? (
            <>
              <p className="m-0 rounded-lg border border-[color-mix(in_srgb,var(--accent)_25%,transparent)] bg-[color-mix(in_srgb,var(--accent)_6%,transparent)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--fg-3)]">
                图生视频：需上传 1 张图片，或从素材库选择 1 张图片。
              </p>
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant={newImagePath ? 'secondary' : 'primary'} size="sm" onClick={() => newImageRef.current && newImageRef.current.click()}>
                    <Plus size={12} /> {newImagePath ? '更换图片' : '上传图片（必填，1 张）'}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setNewScenePicker(true)}>
                    从素材选择
                  </Button>
                </div>
                <input ref={newImageRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onNewImage} />
                {newImagePath ? (
                  <div className="flex w-[96px] flex-col gap-1">
                    <div className="h-[64px] w-full overflow-hidden rounded-lg border border-[var(--line)] bg-black/30">
                      <img src={fileUrl(projectId, newImagePath.path)} alt="参考图预览" className="h-full w-full object-cover" />
                    </div>
                    <span className="truncate text-[9.5px] leading-tight text-[var(--fg-3)]">参考图</span>
                  </div>
                ) : null}
                {asArray(newShot.scene_ids).length ? (
                  <Badge tone="accent">已选场景素材</Badge>
                ) : null}
              </div>
            </>
          ) : null}
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[var(--fg-3)]">场景名</span>
            <Input
              value={newShot.scene_name}
              onChange={(e) => setNewShot({ ...newShot, scene_name: e.target.value })}
              placeholder="如：【场景02】卧室门口｜傍晚"
              className="h-9 text-[12.5px]"
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            {newShot.mode !== 'first_last' ? (
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--fg-3)]">镜头</span>
                <Input
                  value={newShot.camera}
                  onChange={(e) => setNewShot({ ...newShot, camera: e.target.value })}
                  placeholder="如：PUSH IN"
                  className="h-9 text-[12.5px]"
                />
              </label>
            ) : null}
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--fg-3)]">时长（秒，1~15）</span>
              <Input
                type="number"
                min={1}
                max={15}
                step={0.5}
                value={newShot.duration}
                onChange={(e) => setNewShot({ ...newShot, duration: e.target.value })}
                className="h-9 text-[12.5px]"
              />
            </label>
          </div>
          {newShot.mode !== 'first_last' ? (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--fg-3)]">画面</span>
              <Textarea
                rows={4}
                value={newShot.visual}
                onChange={(e) => setNewShot({ ...newShot, visual: e.target.value })}
                placeholder="这一镜的画面内容、构图、光线与运镜"
                className="text-[12px]"
              />
            </label>
          ) : null}
          {newShot.mode !== 'first_last' ? (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--fg-3)]">台词（每行一个说话人）</span>
              <Textarea
                rows={2}
                value={newShot.dialogue}
                onChange={(e) => setNewShot({ ...newShot, dialogue: e.target.value })}
                placeholder="角色名：台词"
                className="text-[12px]"
              />
            </label>
          ) : null}
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[var(--fg-3)]">视频提示词（可选）</span>
            <Textarea
              rows={5}
              value={newShot.video_prompt}
              onChange={(e) => setNewShot({ ...newShot, video_prompt: e.target.value })}
              placeholder="填写后直接用它出片；留空则由 Agent 按 h3-prompt-writing 技能自动生成（含 __MINIMAX_H3_REF_N__ 参考标签）"
              className="font-mono text-[11.5px] leading-relaxed"
              spellCheck={false}
            />
          </label>
          <p className="m-0 text-[11px] leading-relaxed text-[var(--fg-4)]">
            插入后用卡片里的「素材」给它绑定参考角色/场景/音色，再点「生成候选」出片。
          </p>
        </div>
      </Modal>

      {materialPicker ? (
        <MaterialPicker
          projectId={projectId}
          assets={assets}
          category={materialPicker.category}
          mode={materialPicker.mode}
          replaceAssetId={materialPicker.replaceAssetId}
          assignedIds={asArray((shots.find((s) => s.id === materialPicker.shotId) || {})[MATERIAL_FIELD[materialPicker.category]])}
          charIds={asArray((shots.find((s) => s.id === materialPicker.shotId) || {}).character_ids)}
          onPick={applyMaterial}
          onCancel={() => setMaterialPicker(null)}
        />
      ) : null}

      {newScenePicker ? (
        <MaterialPicker
          projectId={projectId}
          assets={assets}
          category="scene"
          mode="add"
          assignedIds={asArray(newShot.scene_ids)}
          onPick={pickNewScene}
          onCancel={() => setNewScenePicker(false)}
        />
      ) : null}

      <BusyOverlay show={!!busy} text={busy} />
    </div>
  );
}

function Detail({ label, value, pre }) {
  return (
    <div className="flex gap-2">
      <span className="shrink-0 text-[var(--fg-4)]">{label}</span>
      {pre ? (String(value || '').length > 200 ? <div className="min-w-0 flex-1"><LongText readOnly value={value} defaultMode="plain" /></div> : <pre className="m-0 whitespace-pre-wrap font-sans">{value}</pre>) : <span>{value}</span>}
    </div>
  );
}

// ic27 首尾帧衔接：分镜卡片的首帧（可承接上一镜 / 手动上传）+ 可选尾帧槽位。
// 出片（生成候选 / 批量出片）时作为关键帧锚定叠加在参考素材上；承接上一镜过期时出片前会自动重抽。
function FrameSlots({ s, projectId, isFirstInChapter, editable, busy, onChain, onUpload, onClear, onLeadIn, onLink, onPreview }) {
  const st = s.first_frame_status || null;
  const hasFirst = !!(s.first_frame_source && s.first_frame_path);
  const hasLast = !!(s.last_frame_source === 'upload' && s.last_frame_path);
  const chained = s.first_frame_source === 'prev_shot';
  const stale = !!(st && st.stale);
  const linkBtn = 'rounded-md border border-[var(--line)] bg-white/[0.02] px-2 py-1 text-[10.5px] text-[var(--fg-3)] transition-colors hover:border-[var(--line-strong)] hover:text-[var(--fg-2)] disabled:cursor-not-allowed disabled:opacity-40';
  const thumb = (path, label) => (
    <div className="flex w-[72px] flex-col gap-1">
      <div
        role="button"
        tabIndex={0}
        onClick={() => onPreview({ image_path: path, name: label })}
        className={'h-[64px] w-[64px] cursor-zoom-in overflow-hidden rounded-lg border bg-black/30 ' + (stale && label.startsWith('首帧') ? 'border-[var(--danger)]' : 'border-[var(--line)]')}
      >
        <img src={fileUrl(projectId, path)} alt={label} loading="lazy" className="h-full w-full object-cover" />
      </div>
      <span className="truncate text-[9.5px] leading-tight text-[var(--fg-3)]">{label}</span>
    </div>
  );
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--line)] bg-white/[0.015] px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="section-label">首尾帧衔接</span>
        {editable ? (
          <div className="flex flex-wrap gap-1">
            <button type="button" className={linkBtn} disabled={isFirstInChapter || !!busy} title={isFirstInChapter ? '本章第一镜没有上一镜' : '取上一镜已选中候选视频的最后一帧作为本镜首帧'} onClick={onChain}>
              {busy === s.id + ':first' ? '抽帧中…' : chained ? '重新承接上一镜' : '承接上一镜'}
            </button>
            <button type="button" className={linkBtn} disabled={!!busy} onClick={() => onUpload('first')}>{hasFirst ? '换首帧图' : '上传首帧'}</button>
            {hasFirst ? <button type="button" className={linkBtn} disabled={!!busy} onClick={() => onClear('first')}>清空首帧</button> : null}
            <button type="button" className={linkBtn} disabled={!!busy} onClick={() => onUpload('last')}>{hasLast ? '换尾帧图' : '上传尾帧（可选）'}</button>
            {hasLast ? <button type="button" className={linkBtn} disabled={!!busy} onClick={() => onClear('last')}>清空尾帧</button> : null}
          </div>
        ) : null}
      </div>
      {/* 衔接状态（Andy 12-05）：首帧＝本镜开头接上一镜最后 22 帧连同声音；尾帧＝下一镜接本镜。写手按剧情标，导出时剪掉重叠 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10.5px] text-[var(--fg-3)]">
          衔接首帧：<span className={s.link?.head ? 'text-[var(--accent)]' : 'text-[var(--fg-4)]'}>{s.link?.head_label || '未标'}</span>
          {s.link?.reason ? <span className="text-[var(--fg-4)]">{'（' + (s.link.auto ? '自动：' : '') + s.link.reason.replace(/^自动：/, '') + '）'}</span> : null}
          <span className="ml-2">衔接尾帧：</span><span className={s.link?.tail ? 'text-[var(--accent)]' : 'text-[var(--fg-4)]'}>{s.link?.tail_label || '—'}</span>
          {s.lead_in?.cross && s.lead_in?.on ? <span className="text-[var(--fg-4)]">{'；跨集：接' + s.lead_in.prev_chapter + '第' + s.lead_in.prev_idx + '镜'}</span> : null}
          {s.lead_in_frames ? <span className="text-[var(--fg-4)]">{'；当前选中候选开头钉了 ' + s.lead_in_frames + ' 帧，导出时剪掉'}</span> : null}
          {s.lead_in?.stale ? <span className="text-[var(--danger)]">{'；' + s.lead_in.stale_reason}</span> : null}
        </span>
        {editable && onLink ? (
          <div className="flex gap-1">
            {[['衔接首帧', '衔接首帧'], ['无需衔接', '无需衔接'], ['衔接尾帧', '衔接尾帧']].map(([v, t]) => (
              <button key={v} type="button" className={linkBtn + ((v === '衔接首帧' && s.link?.head === true) || (v === '无需衔接' && s.link?.head === false) || (v === '衔接尾帧' && s.link?.tail) ? ' border-[var(--accent)] text-[var(--accent)]' : '')} disabled={!!busy}
                onClick={() => { const r = window.prompt('「' + t + '」的理由（连续、同场跳切还是转场，为什么）', s.link?.reason && !s.link?.auto ? s.link.reason : ''); if (r && r.trim()) onLink(v, r.trim()); }}>{t}</button>
            ))}
          </div>
        ) : null}
      </div>
      {hasFirst || hasLast ? (
        <div className="flex flex-wrap items-start gap-2">
          {hasFirst ? thumb(s.first_frame_path, chained ? '首帧 · 承接第' + (st?.prev_idx ?? '?') + '镜' : '首帧 · 手动') : null}
          {hasLast ? thumb(s.last_frame_path, '尾帧 · 手动') : null}
          {stale ? (
            <p className="m-0 max-w-[360px] rounded-lg border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] px-2 py-1.5 text-[10.5px] leading-relaxed text-[var(--danger)]">
              首帧已过期：{st.reason}。{chained ? '点「重新承接上一镜」；或直接生成，出片前会自动按上一镜当前选中候选重抽。' : ''}
            </p>
          ) : null}
        </div>
      ) : (
        <span className="text-[10.5px] text-[var(--fg-4)]">未设置：本镜不锚定首/尾帧（与之前一样只用参考素材）。</span>
      )}
    </div>
  );
}

function RefThumb({ projectId, a, onPreview, onReplace, onRemove }) {
  return (
    <div className="group/ref relative flex w-[72px] flex-col gap-1">
      <div
        role="button"
        tabIndex={0}
        onClick={() => a.image_path && onPreview(a)}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && a.image_path) {
            e.preventDefault();
            onPreview(a);
          }
        }}
        className="relative h-[64px] w-[64px] cursor-zoom-in overflow-hidden rounded-lg border border-[var(--line)] bg-black/30"
      >        {a.image_path ? (
          <img src={fileUrl(projectId, a.image_path)} alt={a.name} loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-[9px] text-[var(--fg-4)]">{ASSET_CATEGORY_LABEL[a.category] || a.category}</span>
        )}
        {onReplace || onRemove ? (
          <span className="absolute inset-0 flex items-center justify-center gap-1 bg-black/60 opacity-0 transition-opacity group-hover/ref:opacity-100">
            {onReplace ? (
              <span
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  onReplace();
                }}
                className="rounded bg-white/10 px-1 py-0.5 text-[9px] text-white/90 hover:bg-white/20"
              >
                替换
              </span>
            ) : null}
            {onRemove ? (
              <span
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove();
                }}
                className="rounded bg-white/10 px-1 py-0.5 text-[9px] text-white/90 hover:bg-white/20"
              >
                ×
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      <span className="truncate text-[9.5px] leading-tight text-[var(--fg-3)]" title={a.name}>
        {a.name}
      </span>
    </div>
  );
}
