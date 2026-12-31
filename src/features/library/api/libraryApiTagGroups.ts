import { invoke } from '@tauri-apps/api/core';

import type { McpTagGroup, McpTagGroupInput } from '@/shared/types/mcpServer';
import type { ProjectId } from '@/shared/utils/workspaceRef';

// ─── MCP Tag Groups ───────────────────────────────────────────────────────────

export async function getMcpTagGroups(): Promise<McpTagGroup[]> {
  const dtos = await invoke<McpTagGroupDto[]>('get_mcp_tag_groups');
  return dtos.map(dtoToMcpTagGroup);
}

export async function createMcpTagGroup(input: McpTagGroupInput): Promise<McpTagGroup> {
  const dto = await invoke<McpTagGroupDto>('create_mcp_tag_group', {
    name: input.name,
    description: input.description ?? null,
    icon: input.icon ?? null,
  });
  return dtoToMcpTagGroup(dto);
}

export async function deleteMcpTagGroup(id: string): Promise<void> {
  await invoke<void>('delete_mcp_tag_group_cmd', { id });
}

export async function updateMcpTagGroup(
  id: string,
  input: Partial<McpTagGroupInput>,
): Promise<McpTagGroup> {
  const dto = await invoke<McpTagGroupDto>('update_mcp_tag_group_cmd', {
    id,
    name: input.name ?? null,
    description: input.description ?? null,
    icon: input.icon ?? null,
  });
  return dtoToMcpTagGroup(dto);
}

export async function reorderMcpTagGroups(ids: string[]): Promise<void> {
  await invoke<void>('reorder_mcp_tag_groups_cmd', { ids });
}

export async function addServerToMcpTagGroup(tagGroupId: string, serverId: string): Promise<void> {
  await invoke<void>('add_server_to_mcp_tag_group_cmd', { tagGroupId, serverId });
}

export async function removeServerFromMcpTagGroup(
  tagGroupId: string,
  serverId: string,
): Promise<void> {
  await invoke<void>('remove_server_from_mcp_tag_group_cmd', { tagGroupId, serverId });
}

// ─── MCP Project Bindings ─────────────────────────────────────────────────────

export async function getProjectMcpTagGroups(projectId: ProjectId): Promise<McpTagGroup[]> {
  const dtos = await invoke<McpTagGroupDto[]>('get_project_mcp_tag_groups_cmd', { projectId });
  return dtos.map(dtoToMcpTagGroup);
}

export async function setProjectMcpTagGroups(
  projectId: ProjectId,
  tagGroupIds: string[],
): Promise<void> {
  await invoke<void>('set_project_mcp_tag_groups_cmd', { projectId, tagGroupIds });
}

export async function applyProjectMcpServers(
  projectId: ProjectId,
  projectPath: string,
): Promise<void> {
  await invoke<void>('apply_project_mcp_servers_cmd', { projectId, projectPath });
}

// ─── DTO helpers ──────────────────────────────────────────────────────────────

interface McpTagGroupDto {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  sort_order: number;
  server_count: number;
}

function dtoToMcpTagGroup(dto: McpTagGroupDto): McpTagGroup {
  return {
    id: dto.id,
    name: dto.name,
    description: dto.description,
    icon: dto.icon,
    sortOrder: dto.sort_order,
    serverCount: dto.server_count,
  };
}
