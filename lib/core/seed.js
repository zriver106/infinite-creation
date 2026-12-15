// 出图种子（总导 12-14）：资产出图、场景多视角、首尾帧 rig 原来都用固定种子（7、11、31），
// 退回重出时底图和提示词差不多，模型就出同一张，连退几轮白耗。改成按名字和轮次算：同一轮能复现，重跑换新种子。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 名字 → 种子（1 … 2^31-1），同名同种子。 */
export function seedFromName(name) {
  return (parseInt(crypto.createHash('md5').update(String(name)).digest('hex').slice(0, 8), 16) % 2147483646) + 1;
}

/** 第 run 轮的第 i 个种子。 */
export function runSeed(name, run, i = 0) {
  return seedFromName(String(name) + '#r' + run + (i ? '#' + i : ''));
}

const safe = (k) => String(k).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 120);

/** 这个名字跑到第几轮（从 1 起），每调用一次加一。计数放在 <dir>/<key>.run，一个名字一个文件，不同名字并发互不影响。 */
export function nextRun(dir, key) {
  const f = path.join(dir, safe(key) + '.run');
  let n = 0;
  try { n = parseInt(fs.readFileSync(f, 'utf8'), 10) || 0; } catch {}
  n += 1;
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, String(n)); } catch {}
  return n;
}
