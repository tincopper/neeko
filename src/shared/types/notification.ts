/**
 * 应用级通知域的前端类型镜像。
 *
 * 与 `src-tauri/src/notification/types.rs` 手动同步（项目约定，无代码生成）：
 * `NotificationSettings`（config.json 持久化 + IPC）serde 为 camelCase。
 * 改动 Rust 侧必须同步本文件并跑 `pnpm type-check`。
 *
 * 注意：这里只有**设置**镜像，没有 `NotificationDraft` —— Agent 通知只走系统通知通道，
 * 不向后端 emit 应用内载荷（旧 `notification-delivered` 通道已删除）。
 */

/** 通知语义类别 —— 闭集（与后端 `NotificationClass` 的 snake_case 序列化一致）。
 * 用于设置页的类别/事件开关映射；不是 IPC 载荷类型。 */
export type NotificationClass = 'action_required' | 'completed' | 'failed';

/** 用户通知设置（三层开关：全局 → 类别 → 事件覆盖；镜像后端 camelCase）。 */
export interface NotificationSettings {
  enabled: boolean;
  actionRequired: boolean;
  completed: boolean;
  failed: boolean;
  /** 事件级覆盖，键 = `{domain}.{event_key}`（后端 agent 投影 `event_keys` 一一对应）。 */
  eventOverrides: Record<string, boolean>;
  /** 仅在窗口失焦时通知（默认 true）。 */
  suppressWhenFocused: boolean;
  /** 外部 Agent CLI hook 主开关（R6.5，默认关 —— 用户全局配置是客人的家，须显式同意）。
   *
   * 本域只持有该**主开关意图**：文件的安装/卸载由 agent 域承担（`agent_hooks_apply` 命令 →
   * `agent/hooks/install/`），前端在保存设置后串行触发。核心域不 import 业务域，
   * 故此处刻意不写具体落点函数名 —— 联动契约见
   * `.trellis/spec/backend/agent-hooks-domain.md`「两个开关的分工」。
   *
   * **逐 CLI 例外不在这里**：`{"claude": false}` 这类业务身份属于 agent 域，
   * 落在 config.json 的 `agentHookSources` 键（见 `agent/hooks/install/config/settings.rs`
   * 的分工说明）—— 写进本类型会让核心域出现 CLI 名字（父任务 design T4 禁止的形态）。 */
  cliHooks: boolean;
  /**
   * 「是否已经向用户征询过装 hook」（默认 `false`）。
   *
   * 与 `cliHooks` 是两件事：那个是「同意了吗」，这个是「问过没有」。只有一个布尔时，
   * 用户拒绝后每次进入相关界面都要再问一遍（骚扰），或者默认就当问过（于是永远没人
   * 被告知有这条能力）。
   */
  cliHooksPrompted: boolean;
  /** 节流与合并窗口（秒）——UI 高级项。 */
  throttleSecs: number;
  mergeWindowSecs: number;
  /** 通知正文最大字符数。 */
  bodyMaxChars: number;
}

/** 设置页的事件行清单（数据驱动：新业务/新事件 = 加一行数据，组件逻辑零改动）。
 * 事件键与 `src-tauri/src/agent/chat/notify.rs::event_keys` 常量一一对应。 */
export const NOTIFIABLE_EVENTS = [
  { key: 'agent.approval_requested', label: 'Agent needs approval' },
  { key: 'agent.input_requested', label: 'Agent needs input' },
  { key: 'agent.turn_completed', label: 'Agent turn completed' },
  { key: 'agent.session_failed', label: 'Agent session failed' },
] as const;

/** 单个 CLI 的 hook 安装状态（镜像 Rust `agent::hooks::writers::HookInstallStatus`，camelCase）。 */
export interface HookInstallStatus {
  /** CLI 标识 —— 与后端 `targets::HookTarget.source` 同源（路由段与展示名同一个事实）。 */
  source: string;
  path: string;
  installed: boolean;
  versionCurrent: boolean;
  /**
   * **自供源**（镜像 Rust `HookInstallStatus::self_supplied`）：上报由该 CLI 自己的
   * 插件完成，Neeko 不提供安装腿。
   *
   * 与 `path === ''` **不是同一件事**：`path` 空还可能是「目录定位不到」
   * （CLI 本机未初始化）—— 那种仍要展示，用户可能要装它。
   * 自供源根本不该出现在开关列表里（拨动它没有任何效果）。
   *
   * 当前唯一自供源是 `dsh`（`packages/dsh-neeko` 负责上报）。
   */
  selfSupplied: boolean;
  /**
   * CLI 侧信任态（镜像 Rust `HookInstallStatus::trusted`）：
   * - `null` = 该 CLI 无信任概念（无需展示）；
   * - `true` = 需要且已确认；
   * - `false` = **已安装但用户还没在 CLI 里确认** → 该面功能不生效。
   *
   * 目前只有 Codex 的 `hooks.json` 面（审批通知）需要：Codex 会对未信任的 hook
   * 静默跳过且不报错，必须在 UI 上如实提示，否则又是「装了但没通知」。
   */
  trusted: boolean | null;
}

/**
 * hook 应用结果状态（镜像 Rust `HookApplyStatus`，snake_case 序列化）。
 *
 * 机器可读枚举是双端唯一判据 —— 前端禁止再按英文散文子串分类（后端改个词就会静默错分类）。
 */
export type HookApplyStatus = 'applied' | 'unchanged' | 'removed' | 'skipped' | 'failed';

/** 单个 CLI 的 hook 应用回执（镜像 Rust `HookApplyOutcome`，camelCase）。 */
export interface HookApplyOutcome {
  source: string;
  status: HookApplyStatus;
  /** 人类可读补充（失败/跳过缘由；正常时为空串）。 */
  detail: string;
}

/** 默认设置（与后端 `NotificationSettings::default()` 同步）。 */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  actionRequired: true,
  completed: true,
  failed: true,
  eventOverrides: {},
  suppressWhenFocused: true,
  cliHooks: false,
  cliHooksPrompted: false,
  throttleSecs: 2,
  mergeWindowSecs: 3,
  bodyMaxChars: 200,
};
