/**
 * LSP 事件流 hub：**每种事件全应用只 `listen` 一次**，按 `payload.projectPath` 扇出。
 *
 * # 为什么存在
 *
 * 事件名是传输层地址，字母表由传输层决定（Tauri 2 只接受 `[alnum - / : _]`）；项目路径
 * 是领域数据，字母表无界（空格 / `.` / `\` / `$` / 中文 …）。把后者拼进前者，名字的合法性
 * 就依赖用户给目录起什么名字 —— 真机事故形态：`My Project` / `neeko.v2` 下 `listen` 直接
 * reject，`subscribeToProject` 在返回 unlisten 之前抛出，该项目的会话状态、诊断、
 * `workspace/applyEdit` 四条通道**全部静默失效**。
 *
 * 正确形态（本仓 DAP / file-changed / git-status / LSP profile 早已如此）：事件名是常量，
 * 身份进载荷，路由是消费方的事。本模块就是「消费方」的**唯一收口** —— `lspStore` 与
 * `TauriLspTransport` 不再各自比较 `projectPath`（G3）。
 *
 * # 不变量
 *
 * ① `refCount 0→1` 才 `listen(常量)`；`1→0` 注销并清空订阅者集合。
 * ② 代际守卫：`listen` 是异步的，resolve 时若已换代（stop 后又 ensure）则就地注销，
 *    不覆盖新监听（形态照 `shared/hooks/useFileChangedEvent.ts`）。
 * ③ `listen` 失败：`console.error` + **重置该事件状态** —— 留下 `refCount > 0` 的假活态
 *    会让后续订阅永远不重试（正是今天 `bridge.subscribedRef` 的缺陷形态）。
 * ④ 载荷形状由泛型约束 `T extends { projectPath: string }` 保证：新增事件漏带该字段
 *    时订阅处直接 `tsc` 报错（G5，从纪律变成类型）。
 *
 * 订阅是**同步**的：返回的 `UnlistenFn` 立刻可用，调用方不需要 `await`，也就不存在
 * 「先订阅后拉取」的往返窗口与 in-flight 注销竞态。
 */
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import {
  LSP_APPLY_EDIT_EVENT,
  LSP_DIAG_EVENT,
  LSP_PROFILE_EVENT,
  LSP_PROGRESS_EVENT,
  LSP_SESSION_EVENT,
} from '@/shared/events';
import { safeUnlisten } from '@/shared/utils/safeUnlisten';

/** 走本 hub 的 LSP 事件名（全是常量，不含任何插值）。 */
export type LspEventName =
  | typeof LSP_DIAG_EVENT
  | typeof LSP_PROGRESS_EVENT
  | typeof LSP_SESSION_EVENT
  | typeof LSP_APPLY_EDIT_EVENT
  | typeof LSP_PROFILE_EVENT;

interface Subscriber {
  projectPath: string;
  cb: (payload: unknown) => void;
}

interface Channel {
  /** 订阅者数（`subs.size` 的镜像；归零即注销 IPC 监听）。 */
  refCount: number;
  /** 代际：in-flight `listen` resolve 时据此判断是否已换代。 */
  generation: number;
  sharedUnlisten: UnlistenFn | null;
  subs: Set<Subscriber>;
}

const channels = new Map<LspEventName, Channel>();
/**
 * 畸形载荷告警预算：每个事件前 `MALFORMED_WARN_BUDGET` 条可见，之后静默。
 *
 * 为什么不是「只 warn 第一次」：一条坏载荷会把该事件之后的**所有**畸形形态永久静音
 * （包括真正的新故障）。有界计数既防刷屏，又保证不同批次的坏形态仍有露面机会。
 */
const MALFORMED_WARN_BUDGET = 3;
const malformedWarned = new Map<LspEventName, number>();

function channelOf(event: LspEventName): Channel {
  let channel = channels.get(event);
  if (!channel) {
    channel = { refCount: 0, generation: 0, sharedUnlisten: null, subs: new Set() };
    channels.set(event, channel);
  }
  return channel;
}

/**
 * 按 `payload.projectPath` 扇出 —— **过滤只在这里发生**。
 * 畸形载荷（`null` / 缺 `projectPath` / 非字符串）丢弃并**有界**告警（见预算常量），不抛错：
 * 单条坏事件不得打断整批投递。
 *
 * 只向**本代** channel 投递（不从 map 重查）：监听器与 channel 是一对一的，
 * 重置后残留的旧监听器不得把事件送进新一代的订阅者。
 */
function dispatch(channel: Channel, event: LspEventName, payload: unknown): void {
  const projectPath = (payload as { projectPath?: unknown } | null | undefined)?.projectPath;
  if (typeof projectPath !== 'string' || projectPath === '') {
    const warned = malformedWarned.get(event) ?? 0;
    if (warned < MALFORMED_WARN_BUDGET) {
      malformedWarned.set(event, warned + 1);
      console.warn(`[LSP] ${event} payload without projectPath discarded:`, payload);
    }
    return;
  }

  for (const sub of channel.subs) {
    if (sub.projectPath === projectPath) sub.cb(payload);
  }
}

function ensureListening(event: LspEventName, channel: Channel): void {
  if (channel.refCount > 0) return;

  const generation = ++channel.generation;
  listen<unknown>(event, (tauriEvent) => dispatch(channel, event, tauriEvent.payload))
    .then((unlisten) => {
      // 已换代（stop 后又 ensure）或订阅者已走光：就地注销，不覆盖新监听。
      if (generation !== channel.generation || channel.refCount === 0) {
        safeUnlisten(unlisten)();
        return;
      }
      if (channel.sharedUnlisten) safeUnlisten(channel.sharedUnlisten)();
      channel.sharedUnlisten = unlisten;
    })
    .catch((err: unknown) => {
      // 不产生未处理 rejection；重置状态让下一次订阅重试（而不是永久假活）。
      console.error(`[LSP] failed to listen '${event}':`, err);
      channel.generation += 1;
      channel.refCount = 0;
      channel.subs.clear();
      channel.sharedUnlisten = null;
    });
}

/**
 * 同步订阅某个 LSP 事件里属于 `projectPath` 的载荷。
 *
 * @returns 注销函数（同步生效；重复调用是 no-op）。
 */
export function subscribeLspProjectEvent<T extends { projectPath: string }>(
  event: LspEventName,
  projectPath: string,
  cb: (payload: T) => void,
): UnlistenFn {
  const channel = channelOf(event);
  const sub: Subscriber = { projectPath, cb: cb as (payload: unknown) => void };

  ensureListening(event, channel);
  channel.subs.add(sub);
  channel.refCount += 1;

  return () => {
    // 未登记（已被失败重置清掉）时是 no-op：不得把 refCount 减成负数。
    if (!channel.subs.delete(sub)) return;
    channel.refCount -= 1;
    if (channel.refCount > 0) return;

    channel.generation += 1;
    if (channel.sharedUnlisten) {
      safeUnlisten(channel.sharedUnlisten)();
      channel.sharedUnlisten = null;
    }
    channel.subs.clear();
  };
}

/** 测试用：清空模块级状态（照 `__resetLspClientPoolForTests` 先例）。 */
export function __resetLspEventStreamForTests(): void {
  for (const channel of channels.values()) {
    if (channel.sharedUnlisten) safeUnlisten(channel.sharedUnlisten)();
    channel.sharedUnlisten = null;
    channel.subs.clear();
    channel.refCount = 0;
    channel.generation += 1;
  }
  channels.clear();
  malformedWarned.clear();
}
