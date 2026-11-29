import { spawn } from 'node:child_process';

// Native executables accept argv directly. Passing them through cmd.exe removes
// TOML/JSON quotes and interprets shell metacharacters inside ordinary arguments.
// Windows batch launchers still need the shell, as in the existing runner.
export function spawnExternalProcess(command, args, options = {}) {
  const needShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
  return spawn(command, args, { ...options, shell: needShell });
}
