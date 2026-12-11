// 服务保活（总导 12-11）：端口没人听、进程也不在才拉起；有标记不插手；连续 3 次拉不起来停手。全用假端口、假进程表，不起真服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { decide, holdReason, ensureServices, serviceList, MAX_TRIES, STUCK_MS, HOLD_NAME } from '../scripts/command-services.mjs';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ic-svc-'));
const T = 1_800_000_000_000;

test('端口通 → 清零；刚没的先再看一轮；第二轮进程也不在才拉起', () => {
  const o = { procs: [], hold: '', now: T };
  let r = decide(undefined, { ...o, open: false }); assert.equal(r.start, false);
  r = decide(r.st, { ...o, open: false }); assert.equal(r.start, true); assert.equal(r.st.tries, 1);
  r = decide(r.st, { ...o, open: true }); assert.deepEqual(r.st, { misses: 0, tries: 0, downSince: 0 });
});

test('进程还在（正在起 / 卡住）→ 不拉第二份；5 分钟还不通就告警，仍不动它', () => {
  let st; for (let i = 0; i < 5; i++) { const r = decide(st, { open: false, procs: [12], hold: '', now: T + i * 60000 }); assert.equal(r.start, false); st = r.st; }
  assert.equal(st.alarm, undefined);
  const r = decide(st, { open: false, procs: [12], hold: '', now: T + STUCK_MS }); assert.match(r.st.alarm, /端口一直不通/); assert.equal(r.start, false);
});

test('连续 3 次拉不起来 → 停手并告警，之后不再拉；端口恢复后重新计数', () => {
  let st; let starts = 0;
  for (let i = 0; i < 20; i++) { const r = decide(st, { open: false, procs: [], hold: '', now: T + i * 60000 }); if (r.start) starts++; st = r.st; }
  assert.equal(starts, MAX_TRIES); assert.match(st.alarm, /已停手/);
  assert.equal(decide(st, { open: true, procs: [], hold: '', now: T }).st.tries, 0);
});

test('有标记：不拉；停了半小时提醒一声，还是不拉；拿掉标记后正常拉起', () => {
  let r = decide(undefined, { open: false, procs: [], hold: '标记', now: T }); assert.equal(r.start, false); assert.equal(r.st.alarm, undefined);
  r = decide(r.st, { open: false, procs: [], hold: '标记', now: T + 31 * 60000 }); assert.equal(r.start, false); assert.match(r.st.alarm, /有标记/);
  r = decide(r.st, { open: false, procs: [], hold: '', now: T + 32 * 60000 }); assert.equal(r.st.alarm, undefined); r = decide(r.st, { open: false, procs: [], hold: '', now: T + 33 * 60000 }); assert.equal(r.start, true);
});
test('不插手的标记：人为停机、上线占位、上线窗口；开机前就开着的等待窗口没有主人，不算', () => {
  const d = dir(); const p = { wdDir: d, deployHold: path.join(d, 'deploy_hold.STOP'), windowFile: path.join(d, 'w.json'), bootAt: T - 1000, now: T };
  const win = (w) => fs.writeFileSync(p.windowFile, JSON.stringify(w));
  assert.equal(holdReason(p), '');
  win({ until: T + 9e5, opened_at: T - 500, final: false }); assert.match(holdReason(p), /上线窗口/);
  win({ until: T + 9e5, opened_at: T - 5000, final: false }); assert.equal(holdReason(p), '');
  win({ until: T + 9e5, opened_at: T - 5000, final: true }); assert.equal(holdReason(p), '', '开窗的脚本已经随重启没了');
  win({ until: T + 9e5, opened_at: T - 500, final: true }); assert.match(holdReason(p), /上线窗口/);
  win({ until: T - 1, opened_at: T - 500 }); assert.equal(holdReason(p), '');
  fs.writeFileSync(p.deployHold, 'x'); assert.match(holdReason(p), /占位/); fs.rmSync(p.deployHold);
  fs.writeFileSync(path.join(d, HOLD_NAME), 'x'); assert.match(holdReason(p), /人为停机/);
});

test('整轮：只拉没起的那个；进程表查不到就不拉；临拉前端口通了也不拉；启动文件不在直接告警', async () => {
  const d = dir(); const up = { 1: true, 2: false }; const started = []; const logs = [];
  const services = [{ port: 1, name: '甲', cmd: 'a', match: /aaa/ }, { port: 2, name: '乙', cmd: 'b', match: /bbb/ }];
  const base = { wdDir: d, deployHold: path.join(d, 'h'), windowFile: path.join(d, 'w'), bootAt: 0, services, log: (s) => logs.push(s), start: (c) => { started.push(c); return '0 1'; }, open: async (p) => up[p] };
  await ensureServices({ ...base, listProcs: () => null }); await ensureServices({ ...base, listProcs: () => null }); assert.deepEqual(started, []);
  await ensureServices({ ...base, listProcs: () => [{ pid: 9, cmd: 'aaa' }] }); assert.deepEqual(started, []);
  await ensureServices({ ...base, listProcs: () => [] }); assert.deepEqual(started, ['b']);
  up[2] = true; const st = await ensureServices({ ...base, listProcs: () => assert.fail('都通就不查进程表') }); assert.equal(st[2].tries, 0); assert.ok(logs.some((l) => /已恢复/.test(l)));
  up[2] = false; await ensureServices({ ...base, listProcs: () => [] }); let n = 0;
  await ensureServices({ ...base, listProcs: () => [], open: async (p) => (p === 2 ? ++n > 1 : true) }); assert.deepEqual(started, ['b']);
  services[1].needs = path.join(d, '没有这个文件'); await ensureServices({ ...base, listProcs: () => [] });
  const s2 = await ensureServices({ ...base, listProcs: () => [] }); assert.match(s2[2].alarm, /启动文件不在/); assert.deepEqual(started, ['b']);
});

test('清单只有 4610 / 4620 / 4710，不含 ComfyUI；认得出启动窗口；源码里没有杀进程', () => {
  const l = serviceList(); assert.deepEqual(l.map((s) => s.port), [4610, 4620, 4710]);
  for (const s of l) { assert.ok(s.match.test(s.cmd), s.cmd); assert.ok(!/comfy/i.test(s.cmd)); assert.equal(l.filter((x) => x.match.test(s.cmd)).length, 1); }
  for (const f of ['command-services.mjs', 'command-watchdog-keeper.mjs']) assert.ok(!/Stop-Process|taskkill|\.kill\(/i.test(fs.readFileSync(new URL('../scripts/' + f, import.meta.url), 'utf8')));
});
