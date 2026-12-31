import type { FileTreeGitStatus } from '@/shared/types';

// ─── 类型 ─────────────────────────────────────────────────────────────────────

export interface TrackedCounts {
  added: number;
  modified: number;
  deleted: number;
}

/** 重命名计数独立于 modified：徽标字母必须保真显示 R，折叠进桶后信息论上无法还原 */
export interface GitStatusSummary {
  staged: TrackedCounts;
  unstaged: TrackedCounts;
  /** 重命名条目数（暂时与 untracked 同级平铺：当前后端输出单一 status，无 staged/unstaged 来源） */
  renamed: number;
  untracked: number;
  conflict: number;
}

/** 行尾徽标字母（与 Badge 组件解耦，仅表达「哪个状态」） */
export type BadgeLetter = 'M' | 'A' | 'D' | 'R' | 'U' | '!';

export interface Decoration {
  /** 文件名文字颜色 class（text-git-status-* / text-text-*，"高亮行"为 text-text-primary） */
  color?: string;
  /** 行尾徽标字母 */
  badge?: BadgeLetter;
  /** 徽标 chip 类（text + 半透明底色，均来自 --git-status-* 单一色板） */
  chip?: string;
  /** 圆点色 class（bg-git-status-*；供 status dot 消费方取用） */
  dot?: string;
  /**
   * 是否灰化。**由 `color` 派生，不得独立赋值** —— 两者曾各自赋值，出现
   * `{ color: text-text-primary, dimmed: true }` 这种自相矛盾的组合（被忽略的
   * 高亮行）。将来谁要渲染它（如 `opacity-60`），必须先看颜色是不是已经就是
   * muted 档。
   */
  dimmed?: boolean;
}

/** 主导状态（优先级序）：conflict > deleted > modified > renamed > untracked > added。
 * 与 shared/types 的 FileTreeGitStatus 同一词表（视图节点 git_status 字段的类型）。 */
export type DominantStatus = FileTreeGitStatus;

// ─── 语义状态判定（S3 组装期 join 核心）─────────────────────────────────────

/** 单节点语义状态判定结果：`status` 为主导状态（null = 无 git 状态）；
 * `ignored` 是「被忽略」的**原始事实**（与状态共存时呈现层让状态优先） */
export interface NodeGitStatus {
  status: FileTreeGitStatus | null;
  ignored: boolean;
}

/** `resolveNodeStatus` 的输入投影（FilesPanel 由派生 map 构建后注入组装回调） */
export interface NodeStatusInputs {
  fileSummaries: ReadonlyMap<string, GitStatusSummary>;
  folderSummaries: ReadonlyMap<string, GitStatusSummary>;
  ignoredSet?: ReadonlySet<string>;
  collapsedDirs?: ReadonlyArray<string>;
}
