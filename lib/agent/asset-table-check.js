// 描述和主图一致性核对的后台执行（每个项目同一时间只跑一批；不占 GPU，走文本/视觉模型）。
import { Assets, loadConfig, logger, imageToDataUrl, resolveProjectPath } from '../core/index.js';
import { buildVisionUserMessage, extractJson } from '../core/llm.js';
import { brainChat } from './brain.js';
import { checkDescImage, descHash, isRealUi } from '../core/asset-table.js';
import { archivedIdSet, isArchivedAsset } from '../core/asset-archive.js';

// 放 globalThis：server.js 和 Next 路由各加载一份本模块，模块级状态各记各的会互相看不见（总导 12-13 排查，同类坑踩过两次）
const running = globalThis.__icAssetTableRunning || (globalThis.__icAssetTableRunning = new Map());
export const checkRunning = (pid) => running.get(pid) || null;

export function pickForCheck(assets, arch, { assetIds = null, all = false } = {}) {
  // UI 母版（系统光幕这类挂在角色下的界面图）图里本来没有人，不按人物外貌核（12-05 全量核对误报「系统·光幕D版」）
  // 场景（含锚点、多视角图）和有实景的 UI 母版也核（总导 12-05），按门窗、陈设、材质、光线核；人物类照旧跳过 UI 母版
  return assets.filter((a) => a.image_path && !isArchivedAsset(a, arch) && ((['character', 'costume', 'age'].includes(a.category) && !/UI ?母版/.test(String(a.description || ''))) || a.category === 'scene' || isRealUi(a))
    && (assetIds ? assetIds.includes(a.id) : (all || !(a.params && a.params.desc_check) || a.params.desc_check.image !== a.image_path || a.params.desc_check.desc_hash !== descHash(a))));
}

export function startDescCheck(projectId, opts = {}, deps = {}) {
  if (running.has(projectId)) return { started: false, error: '这个项目已有一批核对在跑', running: running.get(projectId) };
  const list = pickForCheck(Assets.list(projectId), archivedIdSet(projectId), opts);
  const st = { total: list.length, done: 0, bad: 0, at: Date.now() };
  running.set(projectId, st);
  (async () => {
    const cfg = loadConfig();
    for (const a of list) {
      try {
        const r = await (deps.check || checkDescImage)(cfg, a, { chat: deps.chat || brainChat, imageDataUrl: (rel) => { const abs = resolveProjectPath(projectId, rel); const im = abs ? imageToDataUrl(abs) : null; return im ? 'data:' + im.mimeType + ';base64,' + im.data : ''; }, buildVisionUserMessage, extractJson });
        if (r) { const cur = Assets.get(a.id); Assets.update(a.id, { params: { ...((cur && cur.params) || {}), desc_check: r } }); if (!r.ok) st.bad++; }
      } catch (e) { logger.warn('资产描述和主图核对失败：' + a.name + '：' + e.message); }
      st.done++;
    }
    logger.info('资产描述和主图核对完成：' + st.done + '/' + st.total + '，不一致 ' + st.bad);
  })().finally(() => running.delete(projectId));
  return { started: true, total: list.length };
}
