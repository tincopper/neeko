/**
 * Resource Library unified types.
 *
 * The Library shell manages three resource kinds — skills, prompts, actions —
 * through a single surface. Skills reuse the existing skillStore; prompts and
 * actions are owned by the library feature.
 */

import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { ManagedSkillDto } from './skill';

/** Resource kinds managed by the Library. */
export type ResourceKind = 'skill' | 'prompt' | 'mcp';

/**
 * Insert target for a prompt.
 * - `agent`: agent input（composer 优先 → 降级 Agent CLI 终端）
 * - `terminal`: 当前终端 PTY
 * - `current`: 当前激活的输入框（焦点端口 → 焦点文本控件 → 激活的 composer / 编辑器 / 终端）
 */
export type PromptInsertTarget = 'agent' | 'terminal' | 'current';

/** View mode for the resource list. */
export type ViewMode = 'grid' | 'list';

/** Scope filter for prompts. */
export type ScopeFilter = 'all' | 'global' | 'project';

/**
 * Unified resource summary used by the Library list/grid.
 *
 * Skills are projected from {@link ManagedSkillDto} via an adapter; prompts and
 * actions map 1:1 from their records.
 */
export interface ResourceSummary {
  id: string;
  kind: ResourceKind;
  name: string;
  description?: string | null;
  tags: string[];
  scope: 'global' | 'project';
  projectId?: ProjectId | null;
  favorite: boolean;
  usageCount: number;
  lastUsedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  /** Kind-specific preview (prompt body snippet / skill description). */
  preview?: string;
  /** Slash command (prompts only, e.g. "review" → /review). */
  slash?: string | null;
}

/**
 * Prompt resource — the primary new entity introduced by the Library.
 */
export interface PromptResource {
  id: string;
  name: string;
  description?: string | null;
  content: string;
  /** Slash command without the leading slash (e.g. "review" → /review). */
  slash?: string | null;
  tags: string[];
  scope: 'global' | 'project';
  projectId?: ProjectId | null;
  variables?: PromptVariable[];
  /** Resource kind: "prompt" (default) or "command". Commands are slash-triggered
   *  templates that get deployed to agent-specific command directories. */
  kind?: string;
  favorite: boolean;
  usageCount: number;
  lastUsedAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

/** A template variable inside a prompt (e.g. `{{branch}}`). */
export interface PromptVariable {
  name: string;
  description?: string;
  default?: string;
  required?: boolean;
}

/**
 * Payload for creating / updating a prompt.
 */
export type PromptInput = Omit<
  PromptResource,
  'id' | 'createdAt' | 'updatedAt' | 'usageCount' | 'lastUsedAt' | 'favorite'
> & {
  /** Resource kind: "prompt" (default) or "command". */
  kind?: string;
};

/** Adapter: managed skill DTO → resource summary for the Library list. */
export function skillToResourceSummary(skill: ManagedSkillDto): ResourceSummary {
  return {
    id: skill.id,
    kind: 'skill',
    name: skill.name,
    description: skill.description,
    tags: skill.tags,
    scope: 'global',
    favorite: false,
    usageCount: 0,
    createdAt: skill.created_at,
    updatedAt: skill.updated_at,
    preview: skill.description ?? undefined,
  };
}
