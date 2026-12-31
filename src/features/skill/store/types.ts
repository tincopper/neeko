import type { StateCreator } from 'zustand';

import type {
  AgentSkillGroup,
  DiscoveredSkillDto,
  ManagedSkillDto,
  SkillView,
  TagGroup,
} from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

export type SkillSourceFilter = 'all' | 'local' | 'git' | 'skillssh';

export interface SkillStoreState {
  skills: ManagedSkillDto[];
  tagGroups: TagGroup[];
  loading: boolean;
  activeSkillView: SkillView;
  searchQuery: string;
  selectedSkillId: string | null;
  activeTagGroupIds: string[];
  /** Tag groups bound to the current project (Project Skills view). */
  projectTagGroups: TagGroup[];
  projectBindingsLoading: boolean;
  /** Last project id we auto-applied skills for (dedupe). */
  lastAppliedProjectId: string | null;
  applyingProjectId: string | null;
  /** Project-local skill counts keyed by project id. */
  projectSkillCounts: Map<string, number>;
  projectSkillCountsLoading: boolean;
  projectSkillCountsError: string | null;
  /** Bound tag-group counts keyed by project id (missing => 0). */
  projectTagGroupCounts: Map<string, number>;
  projectTagGroupCountsLoading: boolean;
  projectTagGroupCountsError: string | null;
  /** Per-agent disk skill groups (left rail counts + Agents view source). */
  agentSkillGroups: AgentSkillGroup[];
  agentSkillGroupsLoading: boolean;
  /** Version counter — bump to signal tag group skill list should re-fetch */
  tagGroupSkillsVersion: number;
  /** Filter by source type. */
  sourceFilter: SkillSourceFilter;
  /** Filter by tag names (AND logic, empty = no filter). */
  tagFilter: string[];
  /** Active agent detail view. */
  activeAgentId: string | null;
  /** Marketplace item count (synced by MarketplaceContent for breadcrumbs). */
  marketplaceTotalItems: number;
}

export interface SkillStoreActions {
  // 数据动作
  refreshSkills: () => Promise<void>;
  /** Re-parse descriptions from disk; then reload list. */
  refreshMetadata: () => Promise<number>;
  /** Clear all managed skills (DB + central files). */
  clearAllSkills: () => Promise<number>;
  deleteSkill: (id: string) => Promise<void>;
  getSkillDocument: (skillId: string) => Promise<string>;
  /** Refresh left-rail agent skill counts (disk scan). */
  refreshAgentSkills: () => Promise<void>;
  /**
   * Refresh all left-rail numeric badges after mutations:
   * Library length (via skills), tag skill_count, agent counts, project disk counts.
   */
  refreshRailCounts: () => Promise<void>;

  // TagGroup 动作
  refreshTagGroups: () => Promise<void>;
  createTagGroup: (name: string, description?: string, icon?: string) => Promise<void>;
  deleteTagGroup: (id: string) => Promise<void>;
  updateTagGroup: (id: string, name: string) => Promise<void>;
  addSkillToTagGroup: (tagGroupIds: string | string[], skillId: string) => Promise<void>;
  removeSkillFromTagGroup: (tagGroupId: string, skillId: string) => Promise<void>;
  syncTagGroup: (tagGroupId: string) => Promise<void>;

  // Project bindings
  loadProjectTagGroups: (projectId: ProjectId) => Promise<void>;
  setProjectTagGroups: (
    projectId: ProjectId,
    tagGroupIds: string[],
    projectPath?: string,
  ) => Promise<void>;
  applyProjectSkills: (projectId: ProjectId) => Promise<void>;
  /** Auto apply on project switch — install only, no remove; deduped. */
  applyProjectSkillsOnSelect: (projectId: ProjectId | null) => Promise<void>;
  refreshProjectSkillCounts: () => Promise<void>;
  /** Bulk refresh bound tag-group counts for all projects. */
  refreshProjectTagGroupCounts: () => Promise<void>;

  // Install 动作
  installLocal: () => Promise<void>;
  scanSkills: () => Promise<DiscoveredSkillDto[]>;
  createSkill: (name: string, content: string) => Promise<void>;
  importDiscoveredSkill: (discoveredPath: string, name?: string) => Promise<void>;
  checkSkillUpdate: (
    skillId: string,
  ) => Promise<{ status: string; remote_revision: string | null }>;
  updateSkillFromSource: (skillId: string) => Promise<void>;
  /** Library-level enable gate for future sync/deploy (does not remove installs). */
  setSkillEnabled: (skillId: string, enabled: boolean) => Promise<void>;

  // 文档编辑
  updateSkillDocument: (skillId: string, name: string, content: string) => Promise<void>;

  // Tag Group 过滤
  fetchSkillsForTagGroup: (tagGroupId: string) => Promise<ManagedSkillDto[]>;

  // UI 动作
  setActiveSkillView: (view: SkillView) => void;
  setSearchQuery: (q: string) => void;
  setSelectedSkillId: (id: string | null) => void;
  setActiveTagGroupIds: (ids: string[]) => void;
  setActiveAgentId: (id: string | null) => void;
  setSourceFilter: (source: SkillSourceFilter) => void;
  setTagFilter: (tags: string[]) => void;
  toggleTagFilter: (tag: string) => void;
  /** Sync marketplace total item count for breadcrumb display. */
  setMarketplaceTotalItems: (count: number) => void;
  /** Patch description after SKILL.md lazy parse (keeps list in sync). */
  patchSkillDescription: (skillId: string, description: string) => void;
}

export type SkillStore = SkillStoreState & SkillStoreActions;
export type SkillSliceCreator<T> = StateCreator<SkillStore, [], [], T>;
