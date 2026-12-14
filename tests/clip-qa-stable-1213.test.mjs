import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const Q = await import('../lib/agent/clip-qa.js');

test('验收输入指纹：同一提示词同一组图同一个值，任一变了就变（12-13 22-7 同一条片判两样）', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qah-'));
  const a = path.join(d, 'a.jpg'), b = path.join(d, 'b.jpg');
  fs.writeFileSync(a, 'AAA'); fs.writeFileSync(b, 'BBB');
  const h1 = Q.qaInputHash('看这条片', [a, b], {});
  assert.equal(Q.qaInputHash('看这条片', [a, b], {}), h1);
  assert.notEqual(Q.qaInputHash('看这条片。', [a, b], {}), h1);
  fs.writeFileSync(b, 'BBC');
  assert.notEqual(Q.qaInputHash('看这条片', [a, b], {}), h1);
});

test('验收站位：「X这侧，朝Y」画里一人是 Y（12-13 11-10）', () => {
  const p = Q.qaPrompt({ frameTimes: [1], cast: [] });
  assert.match(typeof p === 'string' ? p : JSON.stringify(p), /机位在 X 身边、拍的是 Y/);
});
