import { spawn } from 'node:child_process';

// Native executables accept argv directly. Passing them through cmd.exe removes
// TOML/JSON quotes and interprets shell metacharacters inside ordinary arguments.
// Keep the existing shell behavior for batch launchers and extensionless npm
// shims (Windows `where` can return a POSIX shim before its .cmd sibling).
export function spawnExternalProcess(command, args, options = {}) {
  const needShell = process.platform === 'win32' && !/\.(exe|com)$/i.test(command);
  return spawn(command, args, { ...options, shell: needShell });
}
