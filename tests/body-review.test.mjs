// 总导 12-12：人物、服装图审图要对设定里的体型和年龄；露身体的服装尤其要核；体型不符不能人工放行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-body-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');

test('bodyFacts：本行描述＋物主人物的体型年龄；赤膊浴巾标露身体', async () => {
  const W = await import('../lib/core/asset-image-work.js');
  const assets = [
    { id: 'ch', name: '江澈', category: 'character', status: 'done', description: '二十五岁上班族。身材匀称偏瘦，没练过。' },
    { id: 'c1', name: '江澈·赤膊围白浴巾·薄灰褐层', category: 'costume', status: 'done', description: '上身赤膊，腰间围白色浴巾；身材匀称偏瘦、腹部平坦，不画大块肌肉。' },
    { id: 'c2', name: '江澈·上班装', category: 'costume', status: 'done', description: '白衬衫深灰西裤。' },
  ];
  const f = W.bodyFacts('p', { asset_id: 'c1', name: assets[1].name, kind: 'costume' }, { assets: () => assets });
  assert.equal(f.exposed, true);
  assert.ok(f.row.some((x) => x.includes('偏瘦')));
  assert.ok(f.owner_desc.some((x) => x.includes('二十五岁') || x.includes('偏瘦')));
  const g = W.bodyFacts('p', { asset_id: 'c2', name: assets[2].name, kind: 'costume' }, { assets: () => assets });
  assert.equal(g.exposed, false); assert.ok(g.owner_desc.length);
  assert.equal(W.bodyFacts('p', { name: '饭馆', kind: 'scene' }, { assets: () => assets }), null);
});

test('validateReview：人物类判过缺「体型」「年龄」行就不收；有就收', async () => {
  const R = await import('../lib/agent/asset-image-review-mcp.js');
  const checks = Object.fromEntries(Object.keys(R.REVIEW_CHECKS || { appearance_vs_desc: 1 }).map((k) => [k, { ok: true, note: '看了' }]));
  const body = { owner: '江澈', row: ['身材匀称偏瘦'], owner_desc: [], exposed: true };
  const e = R.validateReview({ verdict: 'pass', checks, checklist: [] }, { isPerson: true, body });
  assert.match(e, /体型/); assert.match(e, /露身体/);
  const ok = R.validateReview({ verdict: 'pass', checks, checklist: [{ item: '体型', expected: '偏瘦', seen: '偏瘦无腹肌', ok: true }, { item: '年龄', expected: '二十五', seen: '二十多', ok: true }] }, { isPerson: true, body });
  assert.equal(ok, '');
});
