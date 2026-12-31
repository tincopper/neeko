import { invoke } from '@tauri-apps/api/core';

import type {
  McpServer,
  McpServerInput,
  McpTestResult,
  McpServerTarget,
} from '@/shared/types/mcpServer';
import type { ProjectId } from '@/shared/utils/workspaceRef';

// ─── DTOs (mirror src-tauri/src/skill/commands.rs McpServerDtoOut) ───────────

interface McpServerDto {
  id: string;
  name: string;
  description: string | null;
  command: string;
  url: string | null;
  args: unknown[];
  env: Record<string, string>;
  transport: string;
  scope: string;
  project_id: string | null;
  source_registry: string | null;
  source_ref: string | null;
  tags: string[];
  enabled: boolean;
  usage_count: number;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
}

function dtoToMcpServer(dto: McpServerDto): McpServer {
  return {
    id: dto.id,
    name: dto.name,
    description: dto.description,
    command: dto.command,
    url: dto.url,
    args: dto.args,
    env: dto.env,
    transport: dto.transport as 'stdio' | 'sse' | 'http',
    scope: dto.scope as 'global' | 'project',
    projectId: dto.project_id as ProjectId,
    sourceRegistry: dto.source_registry,
    sourceRef: dto.source_ref,
    tags: dto.tags,
    enabled: dto.enabled,
    usageCount: dto.usage_count,
    lastUsedAt: dto.last_used_at,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
  };
}

function mcpServerToDto(input: McpServerInput): {
  name: string;
  description: string | null;
  command: string;
  url: string | null;
  args: string[] | null;
  env: Record<string, string> | null;
  transport: string | null;
  scope: string | null;
  project_id: string | null;
  source_registry: string | null;
  source_ref: string | null;
  tags: string[] | null;
} {
  return {
    name: input.name,
    description: input.description ?? null,
    command: input.command,
    url: input.url ?? null,
    args: (input.args as string[]) ?? null,
    env: input.env ?? null,
    transport: input.transport ?? null,
    scope: input.scope ?? null,
    project_id: input.projectId ?? null,
    source_registry: input.sourceRegistry ?? null,
    source_ref: input.sourceRef ?? null,
    tags: input.tags ?? null,
  };
}

// ─── MCP Server CRUD ──────────────────────────────────────────────────────────

export async function listMcpServers(): Promise<McpServer[]> {
  const dtos = await invoke<McpServerDto[]>('list_mcp_servers');
  return dtos.map(dtoToMcpServer);
}

export async function saveMcpServer(input: McpServerInput): Promise<McpServer> {
  const dto = await invoke<McpServerDto>('save_mcp_server', {
    input: mcpServerToDto(input),
  });
  return dtoToMcpServer(dto);
}

export async function updateMcpServer(id: string, input: McpServerInput): Promise<McpServer> {
  const dto = await invoke<McpServerDto>('update_mcp_server_cmd', {
    id,
    input: mcpServerToDto(input),
  });
  return dtoToMcpServer(dto);
}

export async function deleteMcpServer(id: string): Promise<void> {
  await invoke<void>('delete_mcp_server_cmd', { id });
}

export async function testMcpServer(id: string): Promise<McpTestResult> {
  const result = await invoke<{
    command_found: boolean;
    command: string;
    message: string;
  }>('test_mcp_server_cmd', { id });
  return {
    commandFound: result.command_found,
    command: result.command,
    message: result.message,
  };
}

// ─── MCP Deployment Targets ───────────────────────────────────────────────────

export async function getMcpServerTargets(serverId: string): Promise<McpServerTarget[]> {
  const dtos = await invoke<McpServerTargetDto[]>('get_mcp_server_targets_cmd', { serverId });
  return dtos.map(dtoToMcpServerTarget);
}

// ─── DTO helpers ──────────────────────────────────────────────────────────────

interface McpServerTargetDto {
  id: string;
  server_id: string;
  agent_id: string;
  target_path: string;
  status: string;
  deployed_at: number | null;
  last_error: string | null;
}

function dtoToMcpServerTarget(dto: McpServerTargetDto): McpServerTarget {
  return {
    id: dto.id,
    serverId: dto.server_id,
    agentId: dto.agent_id,
    targetPath: dto.target_path,
    status: dto.status,
    deployedAt: dto.deployed_at,
    lastError: dto.last_error,
  };
}
