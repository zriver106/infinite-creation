// 屏幕字 UI 母版本机合成（总导 12-06）：屏幕字插入镜（ui_insert）没绑有图的 UI 母版时，系统用本机合成一张——
// 手机屏幕、光幕各一个版式模板（tools/ui_master/compose_ui.py），写上必见原文，大字一行一个元素，16:9 横版；
// 合成后建成 UI 母版资产（道具类，名字带「UI母版」）、绑到这一段，再走现有的 ui_insert 出片。不联网、不占 GPU。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Assets, Shots, projectDir, withWriteContext, ROOT } from './index.js';
import { isUiInsert, uiMasterOfShot } from './ui-insert.js';

const arr = (x) => (Array.isArray(x) ? x : (() => { try { return JSON.parse(x || '[]'); } catch { return []; } })());

/** 插入镜要写的字：packSegments 把屏幕字必见写成 visual 开头的「插入：<原文>。」。 */
export function mustSeeTextOf(shot) {
  const m = /^插入：([\s\S]*?)。/.exec(String((shot && shot.visual) || ''));
  return m ? m[1].trim() : '';
}

// 屏幕上不该出现的占位写法（12-11 第12–14章余额「4,7xx,xxx.xx元（四百七十多万）」原样画上了屏幕）：
// 连续 x 占位、问号占位、括号里的口语换算（中文数字）。必见要写屏幕最终显示的值。
export const SCREEN_PLACEHOLDER_RE = /[0-9,.][xX]+|[xX]{2,}|[？?]{2,}|[（(][^）)]*[一二三四五六七八九十百千万亿][^）)]*[）)]/;
export function screenPlaceholderOf(text) { const m = SCREEN_PLACEHOLDER_RE.exec(String(text || '')); return m ? m[0] : ''; }

/** 一行一个元素：【】括起来的每组一行；没有括号就按空格分。 */
export function linesOf(text) {
  const t = String(text || '').trim();
  const groups = t.match(/【[^】]+】/g);
  if (groups && groups.length) return groups;
  return t.split(/\s+/).filter(Boolean);
}

/** 光幕还是手机：画面或绑定里提到光幕、系统面板的用光幕版式，其余用手机。 */
export function kindOf(shot, assets) {
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const names = ['character_ids', 'costume_ids', 'prop_ids'].flatMap((k) => arr(shot[k])).map((id) => (byId.get(id) || {}).name || '').join(' ');
  return /光幕|系统|面板/.test(String(shot.visual || '') + ' ' + names) ? 'panel' : 'phone';
}

const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);

/** 需要就合成并绑上，返回 { composed, asset } ；已有有图的母版返回 { composed:false }。 */
export function ensureUiMaster(projectId, shot, { python = process.env.IC_RIG_PYTHON || 'python', script = path.join(ROOT, 'tools', 'ui_master', 'compose_ui.py'), run = execFileSync } = {}) {
  if (!isUiInsert(shot)) return { composed: false };
  const assets = Assets.list(projectId);
  const cur = uiMasterOfShot(shot, assets);
  if (cur && cur.image_path) return { composed: false };
  const text = mustSeeTextOf(shot);
  if (!text) throw new Error('第' + shot.idx + '镜是屏幕插入镜，但画面里没有必见原文，合成不了 UI 母版');
  const ph = screenPlaceholderOf(text);
  if (ph) throw new Error('第' + shot.idx + '镜屏幕字里有占位写法「' + ph + '」，不合成 UI 母版：必见要写屏幕上最终显示的值（具体数字），口语换算不写进必见');
  const kind = kindOf(shot, assets);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const phoneProp = arr(shot.prop_ids).map((id) => byId.get(id)).find((a) => a && /手机|平板|屏/.test(a.name));
  const owner = kind === 'panel' ? '系统·光幕' : (phoneProp ? phoneProp.name.split('·')[0] : '手机') + '·屏幕';
  const name = owner + '·' + text.replace(/[【】\s]+/g, '').slice(0, 16) + '·正视UI母版';
  const rel = 'assets/props/' + safe(name) + '_auto.png';
  const abs = path.join(projectDir(projectId), rel);
  run(python, ['-X', 'utf8', script, kind, abs, ...linesOf(text)], { stdio: 'ignore', timeout: 60000, windowsHide: true });
  if (!fs.existsSync(abs)) throw new Error('UI 母版合成失败：' + name);
  let asset = assets.find((a) => a.category === 'prop' && a.name === name);
  withWriteContext('ui-master-compose', () => {
    if (!asset) asset = Assets.create(projectId, { category: 'prop', name, description: '屏幕字插入镜的 UI 母版（系统本机合成，' + (kind === 'panel' ? '光幕' : '手机屏幕') + '版式）：' + text });
    Assets.update(asset.id, { image_path: rel, status: 'done' });
    // 换掉原来绑的同类没图母版，绑上合成的这张
    const keep = arr(shot.prop_ids).filter((id) => { const a = byId.get(id); return !(a && /UI\s*母版/.test(a.name) && !a.image_path); });
    Shots.update(shot.id, { prop_ids: [...new Set([...keep, asset.id])] });
  });
  return { composed: true, asset: Assets.get(asset.id), kind, text };
}
