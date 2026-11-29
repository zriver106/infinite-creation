import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnExternalProcess } from '../lib/agent/external/spawn.js';
import { codex } from '../lib/agent/external/defs/codex.js';

test('native agent receives MCP TOML argv intact through paths with spaces and shell characters', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic argv 中文 '));
  const script = path.join(dir, 'read argv.mjs');
  fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const args = codex.buildArgs({ nodeBin: 'C:\\Program Files\\nodejs\\node.exe', mcpServer: { args: ['C:\\项目 & 资料\\server.mjs', 'a"b', 'x|y', '%DO_NOT_EXPAND%'] }, mcpEnvVars: ['IC_MCP_PROJECT_ID', 'IC_MCP_TOOLSET', 'IC_CONFIG'] });
  try {
    const child = spawnExternalProcess(process.execPath, [script, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stdout.on('data', s => { stdout += s; });
    child.stderr.setEncoding('utf8'); child.stderr.on('data', s => { stderr += s; });
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    assert.equal(code, 0, stderr);
    assert.deepEqual(JSON.parse(stdout), args);
  } finally {
    fs.unlinkSync(script);
    fs.rmdirSync(dir);
  }
});

test('Windows batch launcher still starts through the shell', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-shim-'));
  const script = path.join(dir, 'launch.cmd');
  fs.writeFileSync(script, '@echo off\r\necho %1\r\n');
  try {
    const child = spawnExternalProcess(script, ['probe'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', s => { stdout += s; });
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    assert.equal(code, 0);
    assert.equal(stdout.trim(), 'probe');
  } finally {
    fs.unlinkSync(script); fs.rmdirSync(dir);
  }
});
