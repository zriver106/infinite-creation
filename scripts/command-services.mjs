// 服务保活（总导 12-11）：4610 / 4620 / 4710 不在就拉起。由 command-watchdog-keeper.mjs 每分钟顺带跑一次，不新增计划任务。
// 只拉起、不杀进程；ComfyUI（8188 / 8189）不归这里管，启停归 Andy。
// 拉起前两个条件都要满足：端口没人在听、对应进程也不在（连看两轮），避免起出两份。
// 不插手：上线占位文件、上线窗口、人为停机标记在的时候。连续 3 次拉不起来就停手，写告警（看门狗读 services_state.json 推出去）。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const MAX_TRIES = 3;
export const STUCK_MS = 5 * 60 * 1000;   // 进程在、端口一直不通这么久：报告警，不动它
export const HOLD_ALARM_MS = 30 * 60 * 1000;   // 有标记、服务停着超过这么久：提醒一声，照样不插手
export const HOLD_NAME = 'services_hold.STOP';   // 人为停机：在看门狗目录放这个文件，删掉恢复

export function serviceList({ root = 'C:\\tmp_infinite_creation' } = {}) {
  const live = path.join(root, 'infinite-creation');
  // match 认的是启动用的 cmd 窗口（服务活着它就在）。不按 node 命令行认：别的测试服务也叫 server.js
  const cmd4710 = path.join(root, 'studio_4710_command_20261123', 'run-frontend-command_20261125.cmd');
  return [
    { port: 4610, name: '后端', needs: path.join(root, 'run-backend.cmd'), cmd: `cmd.exe /c "${path.join(root, 'run-backend.cmd')}"`, match: /run-backend\.cmd/i },
    { port: 4620, name: '指挥数据', needs: path.join(live, 'scripts', 'command-preview-server.mjs'), cmd: `cmd.exe /c "call ${path.join(root, 'ic-env.cmd')} && cd /d ${live} && node scripts\\command-preview-server.mjs >> ${path.join(live, 'logs', 'command-preview-4620.log')} 2>&1"`, match: /command-preview-4620\.log/i },
    { port: 4710, name: '前端页面', needs: cmd4710, cmd: `cmd.exe /c "${cmd4710}"`, match: /run-frontend-command[^\\]*\.cmd/i },
  ];
}

export function portOpen(port, host = '127.0.0.1', timeoutMs = 3000) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const end = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => end(false)); s.once('connect', () => end(true)); s.once('error', () => end(false));
  });
}

/** 有没有「别插手」的标记；返回原因或空串。开机前就开着的窗口已经没有主人了，不算。 */
export function holdReason({ wdDir, deployHold, windowFile, bootAt, now = Date.now() }) {
  if (fs.existsSync(path.join(wdDir, HOLD_NAME))) return '人为停机标记 ' + HOLD_NAME;
  if (fs.existsSync(deployHold)) return '上线占位文件 deploy_hold.STOP';
  try {
    const w = JSON.parse(fs.readFileSync(windowFile, 'utf8')); const until = Number(w.until);
    if (until > now && until <= now + 6 * 3600 * 1000 && Number(w.opened_at) >= bootAt) return '上线窗口 ' + (w.by || '');
  } catch { /* 没有窗口 */ }
  return '';
}

/** 一轮判断（纯函数）。st = 该端口上一轮的状态；返回 { st, start, alarm }。 */
export function decide(st, { open, procs, hold, now }) {
  const s = { misses: 0, tries: 0, downSince: 0, ...st };
  if (open) return { st: { misses: 0, tries: 0, downSince: 0 }, start: false };
  s.downSince = s.downSince || now;
  if (hold) {
    const st2 = { ...s, misses: 0, hold };
    if (now - s.downSince >= HOLD_ALARM_MS) st2.alarm = '没在跑，但有' + hold + '，没有拉起；要恢复请先确认并拿掉这个标记';
    return { st: st2, start: false };
  }
  delete s.hold; delete s.alarm;
  if (procs.length) {
    s.misses = 0;
    if (now - s.downSince >= STUCK_MS) s.alarm = '进程在（' + procs.join('、') + '）但端口一直不通，没有动它，请人看';
    return { st: s, start: false };
  }
  s.misses += 1;
  if (s.tries >= MAX_TRIES) { s.alarm = '连续 ' + MAX_TRIES + ' 次拉不起来，已停手，请人看'; return { st: s, start: false }; }
  if (s.misses < 2) return { st: s, start: false };   // 刚没的：再看一轮，可能正在重启
  return { st: { ...s, misses: 0, tries: s.tries + 1, lastTry: now }, start: true };
}

/**
 * @param {{ wdDir:string, deployHold:string, windowFile:string, bootAt:number, listProcs:()=>({pid:number,cmd:string}[]|null), start:(cmd:string)=>string, log:(s:string)=>void, services?:object[] }} o
 */
export async function ensureServices({ wdDir, deployHold, windowFile, bootAt, listProcs, start, log, services = serviceList(), open = portOpen, now = Date.now() }) {
  const file = path.join(wdDir, 'services_state.json');
  let all = {}; try { all = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* 第一次 */ }
  const before = JSON.stringify(all);
  const ups = await Promise.all(services.map((s) => open(s.port)));
  if (ups.every(Boolean)) {
    for (const s of services) if (all[s.port] && all[s.port].downSince) log(`${s.port} ${s.name} 已恢复`);
    const ok = Object.fromEntries(services.map((s) => [s.port, { misses: 0, tries: 0, downSince: 0 }]));
    if (JSON.stringify(ok) !== before) fs.writeFileSync(file, JSON.stringify(ok, null, 1));
    return ok;
  }
  const hold = holdReason({ wdDir, deployHold, windowFile, bootAt, now });
  const procs = hold ? [] : listProcs();
  if (!procs) { log('进程表查询失败，本次不拉服务'); return all; }
  for (const [i, s] of services.entries()) {
    const mine = procs.filter((p) => s.match.test(p.cmd || '')).map((p) => p.pid);
    const r = decide(all[s.port], { open: ups[i], procs: mine, hold, now });
    const old = all[s.port] || {};
    if (r.st.alarm && r.st.alarm !== old.alarm) log(`${s.port} ${s.name}：${r.st.alarm}`);
    if (r.st.hold && r.st.hold !== old.hold) log(`${s.port} ${s.name} 没在跑，但有${r.st.hold}，不插手`);
    if (r.start) {
      // 起之前最后再看一眼端口：判断到现在之间可能已经有人起了
      if (await open(s.port)) r.st = { misses: 0, tries: 0, downSince: 0 };
      else if (s.needs && !fs.existsSync(s.needs)) { r.st.tries = MAX_TRIES; r.st.alarm = '启动文件不在：' + s.needs; log(`${s.port} ${s.name}：${r.st.alarm}`); }
      else log(`${s.port} ${s.name} 没在跑（端口没人听、进程也不在）→ 第 ${r.st.tries} 次拉起：${start(s.cmd)}`);
    }
    r.st.name = s.name; all[s.port] = r.st;
  }
  fs.writeFileSync(file, JSON.stringify(all, null, 1));
  return all;
}
