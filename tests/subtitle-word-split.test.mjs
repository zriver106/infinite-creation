// 12-12 审片类 12：没标点的长句硬切成两屏时，切在词中间（「我应得的工资记得一｜分不少给我打过来哦」）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const PY = process.platform === 'win32' ? 'python' : 'python3';
function havePy() { try { execFileSync(PY, ['-c', 'pass'], { stdio: 'ignore' }); return true; } catch { return false; } }

test('字幕硬切挑词边界：四字格、长数字不拆，均分处是数字就多切一屏', { skip: !havePy() && '没有 python' }, () => {
  const dir = path.resolve('scripts/subtitle');
  const py = `import sys, json\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport script_align as s\nprint(json.dumps([s.split_cues(t) for t in sys.argv[1:]], ensure_ascii=False))`;
  const out = JSON.parse(execFileSync(PY, ['-X', 'utf8', '-c', py, '我应得的工资记得一分不少给我打过来哦！', '今天到账合计四百七十三万六千二百一十八块五你自己看看清楚'], { encoding: 'utf8' }));
  assert.deepEqual(out[0], ['我应得的工资记得一分不少', '给我打过来哦！']);
  assert.ok(out[1].some((c) => c.includes('四百七十三万六千二百一十八块五')), JSON.stringify(out[1]));
  for (const cues of out) for (const c of cues) assert.ok(c.replace(/[，。！？]/g, '').length <= 16, c);
});
