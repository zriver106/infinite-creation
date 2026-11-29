import { MCP_SERVER_NAME } from './shared.js';

// Codex CLI：MCP 通过 -c 覆盖 TOML 配置；prompt 走 stdin。
export const codex = {
  id: 'codex',
  name: 'Codex CLI',
  bin: 'codex',
  versionArgs: ['--version'],
  installUrl: 'https://developers.openai.com/codex/cli',
  promptViaStdin: true,
  mcpMode: 'flag',
  // One-shot brain calls are separate from the MCP production runner.
  // Use existing CLI authentication, but do not inherit user MCP servers or hooks.
  chatFormat: 'codex-jsonl',
  chatArgs({ model, imageFiles = [] }) {
    return [
      'exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '--sandbox', 'read-only', '--json', '--color', 'never',
      '-c', 'approval_policy="never"', '-c', 'project_doc_max_bytes=0',
      '-c', 'web_search="disabled"', '-c', 'agents.enabled=false',
      '-c', 'skills.include_instructions=false', '-c', 'skills.bundled.enabled=false',
      '-c', 'memories.use_memories=false', '-c', 'memories.generate_memories=false',
      ...['shell_tool', 'unified_exec', 'apps', 'browser_use', 'browser_use_external',
        'multi_agent', 'multi_agent_v2', 'js_repl', 'code_mode', 'view_image', 'skill_search']
        .flatMap((name) => ['--disable', name]),
      ...(model ? ['--model', model] : []),
      ...imageFiles.flatMap((file) => ['--image', file]),
      '-',
    ];
  },
  buildArgs({ nodeBin, mcpServer, mcpEnvVars = [] }) {
    return [
      'exec',
      '--skip-git-repo-check',
      '--dangerously-bypass-approvals-and-sandbox',
      '-c', `mcp_servers.${MCP_SERVER_NAME}.command=${JSON.stringify(nodeBin)}`,
      '-c', `mcp_servers.${MCP_SERVER_NAME}.args=${JSON.stringify(mcpServer.args)}`,
      // Codex filters the environment of MCP children. Forward only the named
      // task/runtime keys; values (possibly connection credentials) stay out of argv/logs.
      '-c', `mcp_servers.${MCP_SERVER_NAME}.env_vars=${JSON.stringify([...new Set(mcpEnvVars)])}`,
    ];
  },
};
