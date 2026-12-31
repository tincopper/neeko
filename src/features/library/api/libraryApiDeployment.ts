import { invoke } from '@tauri-apps/api/core';

import type { AgentCapabilities } from '@/shared/types/mcpServer';

// ─── MCP/Command Deployment ───────────────────────────────────────────────────

export async function deployMcpToAgent(
  mcpId: string,
  agentId: string,
  projectPath?: string | null,
): Promise<void> {
  await invoke<void>('deploy_mcp_to_agent', {
    input: { mcpId, agentId, projectPath: projectPath ?? null },
  });
}

export async function listDeployedMcp(
  agentId: string,
  projectPath?: string | null,
): Promise<unknown[]> {
  return invoke<unknown[]>('list_deployed_mcp', {
    agentId,
    projectPath: projectPath ?? null,
  });
}

export async function removeDeployedMcp(
  serverName: string,
  agentId: string,
  projectPath?: string | null,
): Promise<void> {
  await invoke<void>('remove_deployed_mcp', {
    input: { serverName, agentId, projectPath: projectPath ?? null },
  });
}

// ─── Agent Capabilities ───────────────────────────────────────────────────────

export async function getAgentCapabilities(agentId: string): Promise<AgentCapabilities | null> {
  const dto = await invoke<{
    agent_id: string;
    agent_name: string;
    supports_mcp: boolean;
    supports_commands: boolean;
    mcp_transports: string[];
    commands_format: string | null;
    mcp_path: string;
    commands_path: string;
  } | null>('get_agent_capabilities', { agentId });
  if (!dto) return null;
  return {
    agentId: dto.agent_id,
    agentName: dto.agent_name,
    supportsMcp: dto.supports_mcp,
    supportsCommands: dto.supports_commands,
    mcpTransports: dto.mcp_transports,
    commandsFormat: dto.commands_format,
    mcpPath: dto.mcp_path,
    commandsPath: dto.commands_path,
  };
}
