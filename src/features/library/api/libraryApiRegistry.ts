import { invoke } from '@tauri-apps/api/core';

// ─── MCP Registry (marketplace) ──────────────────────────────────────────────

/** One row in the MCP Registry listing (what a marketplace card shows). */
export interface McpRegistrySummary {
  name: string;
  title: string;
  description: string | null;
  version: string | null;
  transports: string[];
  repository: string | null;
  /** GitHub stars (null when unavailable / rate-limited / not a GitHub repo). */
  stars: number | null;
  /** Package downloads (last month; null when unavailable / unsupported registry). */
  downloads: number | null;
  /** Server-declared configuration inputs (Argument schema) — drives dynamic form rendering. */
  inputs: McpRegistryInput[];
  /** Registry lifecycle status: "active" | "deprecated" | "deleted". */
  status: string | null;
  /** Registry last-updated timestamp (RFC3339). */
  updatedAt: string | null;
}

/** A declared configuration input (matches the registry Argument schema). */
export interface McpRegistryInput {
  name: string;
  /** "positional" | "named" (argument type). */
  inputType: string | null;
  /** "string" | "number" | "boolean" | "filepath". */
  format: string | null;
  isRequired: boolean;
  isSecret: boolean;
  isRepeated: boolean;
  default: unknown;
  placeholder: string | null;
  choices: string[];
  /** Positional-arg hint (used in remote URL variable substitution). */
  valueHint: string | null;
}

/** Search response: current page + next pagination cursor. */
export interface McpRegistrySearchResult {
  servers: McpRegistrySummary[];
  nextCursor: string | null;
}

/** An env var entry from server.json (secret values never filled). */
export interface McpRegistryEnvVar {
  name: string;
  isSecret: boolean;
  isRequired: boolean;
  default: string | null;
}

/** Generated launch-config template prefilling the MCP editor. */
export interface McpRegistryGeneratedConfig {
  name: string;
  description: string | null;
  command: string;
  args: string[];
  env: McpRegistryEnvVar[];
  transport: 'stdio' | 'sse' | 'http';
  url: string | null;
  /** Server-declared configuration inputs — drive dynamic form rendering. */
  inputs: McpRegistryInput[];
}

/** Full detail for a single registry server. */
export interface McpRegistryServerDetail {
  summary: McpRegistrySummary;
  generated: McpRegistryGeneratedConfig | null;
  raw: unknown;
}

export function searchMcpRegistry(
  query: string,
  limit: number,
  cursor?: string | null,
): Promise<McpRegistrySearchResult> {
  return invoke<McpRegistrySearchResult>('search_mcp_registry_cmd', {
    query,
    limit,
    cursor: cursor ?? null,
  });
}

export function fetchMcpRegistryServer(name: string): Promise<McpRegistryServerDetail> {
  return invoke<McpRegistryServerDetail>('fetch_mcp_registry_server_cmd', { name });
}
