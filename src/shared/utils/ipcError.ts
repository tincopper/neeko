/**
 * IPC 失败**归属**的唯一机制：给错误加上「域前缀 + 命令名」。
 *
 * # 为什么需要它
 *
 * `invoke` 的 rejection 是裸值（`AppError` 序列化成字符串），不带调用点信息 ——
 * 未处理的 rejection 落到全局 handler 时只剩一句原因，**无法归因到哪个命令**
 * （2026-12-02 真机：日志里只有 `LSP error: Failed to run …`，查不出是哪条命令漏了 catch）。
 *
 * # 为什么机制与策略分开
 *
 * - **机制**（本文件）：怎么把前缀与命令名拼进错误 —— 与任何域无关，可复用；
 * - **策略**（`errorReporting.LOG_ONLY_ERROR_PREFIXES`）：哪些前缀"自带用户面、
 *   只落日志不弹 toast" —— 只有上报层知道，且必须集中在一处。
 *
 * 域只提供自己的前缀常量，两条边都不会长出一个"知道全局策略的 API 层"。
 */
import { errorMessageOf } from './errorReporting';

/**
 * 把基层失败包成带归属的 `Error`。
 *
 * 归一化复用 `errorMessageOf`：对象错误（`{code, message}`）取 `message`，
 * 否则退化为有界 JSON —— 绝不产出 `[object Object]`。
 */
export function tagIpcError(prefix: string, command: string, err: unknown): Error {
  return new Error(`${prefix} ${command}: ${errorMessageOf(err)}`);
}
