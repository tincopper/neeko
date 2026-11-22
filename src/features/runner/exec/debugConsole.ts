/**
 * Debug 控制台输出与失败通知（构建 / 前置阻断 / 启动异常证据的统一落点）。
 */
import { useDebugStore } from '@/features/runner/store/debugStore';
import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/** 构建日志尾部行数（§5：失败时附进 DebugPanel console，≤50 行）。 */
export const MAX_BUILD_LOG_TAIL_LINES = 50;

/**
 * 文本 / 字符串数组 → 失败证据行：切行后只保留尾部 N 行，丢弃空行。
 *
 * `pushBuildLogTail` 与 `failDebugSession` 共用这一处裁剪逻辑 —— 复制两份 50 行规则
 * 迟早在「是否过滤空行」这类细节上分叉。
 */
function tailLines(input: string | readonly string[]): string[] {
  const lines =
    typeof input === 'string' ? input.split('\n') : input.flatMap((line) => line.split('\n'));
  return lines.slice(-MAX_BUILD_LOG_TAIL_LINES).filter((line) => line.trim().length > 0);
}

/**
 * 构建日志尾部 → DebugPanel console（失败证据，失败分类 C2 的统一落点）。
 *
 * 两流由后端**分开**采集（管道各自读取，无跨流时序保证）：stdout（cargo
 * `--message-format=json` / 编译输出）在前，stderr（go/cargo 的报错流）在后，
 * 合并后按行只保留尾部 N 行 —— go 构建失败时 stdout 为空，报错全在 stderr，
 * 不合并则失败原因完全不可见。
 */
export function pushBuildLogTail(stdout: string, stderr = ''): void {
  const push = useDebugStore.getState().pushConsole;
  const merged = stderr ? `${stdout}\n${stderr}` : stdout;
  for (const line of tailLines(merged)) push('err', line);
}

/** 一次会话建立前的失败：短摘要 + 原始证据。 */
export interface DebugFailure {
  projectId: ProjectId;
  /** 通知 + 面板横幅用的短句（≤1 行，不含原始日志）。 */
  message: string;
  /**
   * 进 console 的原始证据：字符串数组（每项按行拆开）或 build 双流。
   * 省略 = 以 `message` 作为证据（Java 前置阻断只有一句可读原因）；
   * 显式 `[]` = 不推任何行。
   */
  detail?: string[] | { stdout?: string; stderr?: string };
}

/** 把 `detail` 规整成 console 行（统一走 `tailLines`）。 */
function failureLines(detail: DebugFailure['detail'], message: string): string[] {
  if (Array.isArray(detail)) return tailLines(detail);
  if (detail) {
    const stdout = detail.stdout ?? '';
    const stderr = detail.stderr ?? '';
    return tailLines(stderr ? `${stdout}\n${stderr}` : stdout);
  }
  return tailLines(message);
}

/**
 * 会话建立前的失败**唯一出口**（构建失败 / 产物解析失败 / Java 前置阻断）。
 *
 * 顺序固定：① 认领写入归属（后续 `pushConsole` 才能盖对戳）→ ② 推原始证据尾部
 * → ③ 置 error + errorProjectId + 打开 Console 页签 → ④ 发同一摘要的通知。
 *
 * 这样「通知说去看 console」与「console 真有内容」由同一次调用保证 —— 此前两条链路
 * 各自 `pushConsole` + `notifyDebugError`，漏写 `error`/`panelOpen` 时用户只会看到空面板。
 */
export function failDebugSession(failure: DebugFailure): void {
  const { projectId, message } = failure;
  const store = useDebugStore.getState();
  store.claimConsole(projectId);
  for (const line of failureLines(failure.detail, message)) {
    store.pushConsole('err', line);
  }
  store.setPanelError(projectId, message);
  notifyDebugError(message);
}

export function notifyDebugError(message: string): void {
  useNotificationStore.getState().addNotification({ type: 'error', title: 'Debug', message });
}
