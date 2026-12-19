import type { AgentConfig } from '@/shared/types/agent';

export type SkillView = 'local' | 'marketplace' | 'project' | 'agents';
export type DiffMode = 'unified' | 'split';
export type AppTheme = string;

export const BUILTIN_THEMES = ['dark', 'light', 'one-dark-pro', 'claude', 'classic-dark'] as const;

export interface ThemeListItem {
  name: string;
  label: string;
  isBuiltin: boolean;
}

export interface CustomThemeData {
  name: string;
  variables: Record<string, string>;
}

/** Global LSP auto-start policy. */
export type LspAutoStart = 'onFirstFile' | 'onProjectSelect' | 'manual';

/** User-defined language server bound by file_extensions. */
export interface CustomLspServerConfig {
  id: string;
  languageId: string;
  displayName?: string;
  /** argv, e.g. ["foo-lsp", "--stdio"] */
  command: string[];
  /** Extensions without leading dots, e.g. ["proto", "foo"] */
  file_extensions: string[];
  rootMarkers?: string[];
  autoStart?: LspAutoStart;
  /** LSP InitializeParams.initializationOptions (any JSON). */
  initializationOptions?: unknown;
}

/** Extension claimed by multiple language servers (last registration wins). */
export interface LspExtensionConflict {
  extension: string;
  winnerLanguageId: string;
  displacedLanguageIds: string[];
}

/** 补全接受时是否自动应用附加编辑（自动导入），默认 `'auto'`。 */
export type LspImportStrategy = 'auto' | 'ask' | 'never';

export interface LspConfig {
  /** Default auto-start for built-in servers. */
  autoStart: LspAutoStart;
  /** Minutes after leaving a project before stopping its LSP sessions. */
  deactivateStopMinutes: number;
  customServers: CustomLspServerConfig[];
  /**
   * 补全接受时附加编辑（自动导入）的应用策略（M4 / R4）。
   *
   * `auto` 放行（现状行为）/ `ask` 有编辑时弹确认 / `never` 只插入标识符。
   * 纯前端策略，后端只做持久化透传（`LspSettings.import_strategy`）。
   */
  importStrategy: LspImportStrategy;
  /**
   * gutter 层级标识开关（R6/P2，默认开）。
   *
   * 关闭即**不注册** gutter contribution（不是「注册了但画空」）：gutter 与没有该
   * 功能时逐字一致（design §6 G5）。缺字段回落 `true`（老 config.json 向后兼容）。
   */
  hierarchyGutter: boolean;
  /**
   * 服务器设置覆盖：`{ "<languageId>": <设置子树> }`（自由形状）。
   *
   * **它是「用户覆盖」层的唯一事实源**：设置面板按
   * `features/settings/components/lspServerSettings.ts` 的 spec 表写入对应路径，
   * 后端 `LspSettings.serverSettings` 读同一棵树。两侧同键是「设置能生效」的
   * 结构性前提（历史上面板写 `includeDecompiledReferences`、后端读
   * `projectSettings`，用户的改动永远进不了会话）。
   *
   * 形状自由是有意的：每个服务器的设置树不同，强类型化只会得到一堆
   * `Option<Value>`。缺字段回落 `{}`（老 config.json 向后兼容）。
   */
  serverSettings: Record<string, unknown>;
}

/**
 * 注释译文的显示形态。
 *
 * 定义在这里（而不是 `editor/comment/commentTranslations.ts`）的原因：
 * 它同时是**配置契约**（`AppConfig.translation.commentMode` 的取值）与**渲染模式**。
 * 配置层必须能引用它，而 `shared/` 不得反向依赖 `features/` —— 所以权威定义在 shared，
 * 渲染层复用。此前两处各写一份联合，加一种模式要改两边、漏一边不报错。
 */
export type CommentDisplayMode = 'below' | 'inline' | 'hover' | 'off';

/** 用户自定义代码模块（编辑器补全前缀触发；body 使用 CodeMirror snippet 语法）。 */
export interface CodeSnippet {
  id: string;
  name: string;
  prefix: string;
  body: string;
  description?: string;
  /** 规范 languageId 列表（`languageForPath` 值域）；缺省 / 空数组 = 所有语言。 */
  languages?: string[];
  enabled?: boolean;
}

export interface AppConfig {
  theme: AppTheme;
  appearanceFontSize: number;
  editorFontSize: number;
  terminalFontSize: number;
  diffMode: DiffMode;
  shell: string;
  /** @deprecated 旧字段，保留兼容读取，写入时同步 monoFontFamily */
  fontFamily: string;
  /** 新：mono 角色字体（终端+编辑器+全部 font-mono），替代 fontFamily */
  monoFontFamily?: string;
  /** 预留：UI 角色字体，本期不暴露 UI */
  uiFontFamily?: string;
  customIdes: { name: string; command: string }[];
  ideCommandOverrides: Record<string, string>;
  customAgents: AgentConfig[];
  agentSelectorShowPresetBar: boolean;
  agentSelectorCompactMode: boolean;
  hiddenAgentIds: string[];
  shortcuts: Record<string, string>;
  terminalGpuAcceleration: boolean;
  enablePiThemeSync: boolean;
  enableOpenCodeThemeSync: boolean;
  /** 是否允许从 View 菜单打开 DevTools（release 构建需启用 devtools feature）。 */
  enableDevTools: boolean;
  /** 切换 file tab 时自动在文件树中定位该文件。 */
  autoLocateFileOnTabSwitch: boolean;
  /** 编辑器左侧 Git 行级变更高亮（IDEA 风格变更条 + 行/词背景），默认开启。 */
  editorGitChangeHighlight: boolean;
  /** 用户自定义代码模块（按语言 / 前缀触发的 snippet 补全）。 */
  codeSnippets?: CodeSnippet[];
  /** 启动后自动检查应用更新（默认开启；关闭后仍可从 About 页手动检查）。 */
  autoCheckUpdates?: boolean;
  /**
   * 用户级文件监听排除（VS Code `files.watcherExclude` 式 gitignore 方言 glob，
   * 相对项目根，支持 `**`）。未配置（缺省 / 空数组）= 只遵循 .gitignore + 硬噪声。
   */
  watcherExclude?: string[];
  /** Language server settings (profile soft-warm, custom servers, idle recycle). */
  lsp: LspConfig;
  /** Project-id → favorite branch names, persisted across sessions. */
  favoriteBranches: Record<string, string[]>;
  /** AI 文档翻译默认项（工具条选择器以此初始化）。 */
  translation?: {
    agentId?: string;
    modelId?: string;
    targetLanguage?: string;
    /**
     * 注释译文的默认显示模式（U1 定案：`below`）。
     *
     * `off` 表示装了能力但不默认显示 —— 写代码时用户会立刻想要这个。
     */
    commentMode?: CommentDisplayMode;
    /** 打开文件即预热注释翻译（默认关：首次冷启动有成本）。 */
    commentAutoWarm?: boolean;
  };
}
