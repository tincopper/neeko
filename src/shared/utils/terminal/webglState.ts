import type { Terminal } from '@xterm/xterm';

import { createWarmSet, WEBGL_WARM_CAPACITY, type WebglRecoveryState } from '../webglRecovery';

/**
 * 终端渲染器计划（确定性渲染器选型）。
 *
 * 背景与不变式（renderer-plan 设计，根治 _linkifier2 竞态与意外降级）：
 * 1. 能力探测（detectWebgl）在启动期同步完成并缓存 —— 「支不支持」是确定事实，
 *    不在终端生命周期内反复判断；
 * 2. 模块预热（preloadRendererAddons，main.tsx 启动时调用）把唯一的真实异步
 *    import 挪到「不存在任何终端」的时机；运行期 await import 命中模块缓存 →
 *    续体在微任务阶段原子执行，dispose（宏任务）无法插入 —— 竞态窗口结构性闭合；
 * 3. 降级只允许发生在真正的能力边界上（loadAddon 同步失败），且必须打点
 *    （reportFrontendError）—— 意外的静默降级 = 功能不健全（DOM renderer 正是
 *    TUI 内存风暴的根源：每格一个 span，高频重绘下 WebContent RSS 暴涨）。
 */
export type RendererPlan = 'webgl' | 'canvas';

/**
 * 面向 WebglAddon 的最小接口（decoupled from @xterm/addon-webgl 类型，
 * 便于测试注入 fake）。宿主只消费 onContextLoss 事件、clearTextureAtlas
 * 自愈与 dispose。
 *
 * onContextLoss 双形状（design D7.7）：
 *  - 真实 addon（typings L18）：`IEvent<void>` —— **可调用事件函数本身**；
 *  - 测试 fake：`{ event(cb) }` 事件对象。
 * 订阅一律经 subscribeContextLoss 归一化，禁止直接 `.event()`。
 */
export interface WebglAddonLike {
  onContextLoss?:
    | ((cb: () => void, ...rest: unknown[]) => unknown)
    | { event(cb: () => void, ...rest: unknown[]): unknown };
  clearTextureAtlas?(): void;
  dispose(): void;
}

/**
 * WebGL 上下文丢失恢复处理器：按 webglRecovery 策略决定重载 addon 或降级
 * Canvas。返回新 addon 或 null（降级 / 重载失败）；外部经 loadWebglRenderer
 * 重新订阅后续 onContextLoss。
 */
export type WebglRecoveryHandler = (
  term: Terminal,
  state: WebglRecoveryState,
) => Promise<WebglAddonLike | null>;

/**
 * 活跃 WebGL 注册：以终端为键记录当前渲染器 addon 引用 + 恢复链退订函数，
 * 供上下文丢失重载 / suspend / degrade 时显式退订并 dispose 旧 addon。
 * WeakMap 键为终端对象，终端被 GC 后条目自动回收，不泄漏。
 */
interface WebglRegistration {
  addon: WebglAddonLike;
  unsubscribe: (() => void) | null;
}

export const webglAddons = new WeakMap<object, WebglRegistration>();

/**
 * 订阅返回值归一化：真实 WebglAddon.onContextLoss.event 返回
 * IDisposable（{ dispose() }），测试 fake 返回裸退订函数，两者皆容。
 */
export function toUnsubscribe(ret: unknown): (() => void) | null {
  if (typeof ret === 'function') return ret as () => void;
  const dispose = (ret as { dispose?: unknown } | null)?.dispose;
  if (typeof dispose === 'function') return () => (ret as { dispose(): void }).dispose();
  return null;
}

/**
 * 终端渲染器生命周期元数据（借鉴 orca pane-webgl 状态机裁剪版）：
 * plan / 恢复计数 / suspend 标记等须跨「suspend → resume」存活的状态统一
 * 挂在此处 —— 若存 applyRenderer 局部闭包，tab 切走（suspend）再切回
 * （resume）时恢复链计数会丢失，重载次数上限形同虚设（风暴放大器）。
 *
 * - plan: applyRenderer 时的确定性选型，resume 依赖它决定是否重建 GL；
 * - state: onContextLoss 恢复计数（reloads / lastReloadAt），跨 suspend 存活；
 * - suspended: 已 suspend（addon 已 dispose，等待下次 attach resume）；
 * - lastHealAt: healWebglRenderer 节流时间戳（shouldHealWebgl 消费）。
 *
 * WeakMap 键为终端对象，随终端 GC 自动回收，不泄漏。
 */
interface RendererMeta {
  plan: RendererPlan;
  state: WebglRecoveryState;
  suspended: boolean;
  lastHealAt: number;
  /**
   * P0-B 字体兜底 heal 时间戳（独立于 attach-heal 的 lastHealAt：
   * 启动期常驻终端的 fonts.ready 可能落在 attach-heal 30s 窗口内，
   * 共用戳会被节流吞掉 → 首帧锁死的 fallback 字形补不回来）。
   */
  fontHealAt: number;
  /**
   * 视图当前不可见（tab 切走）。隐藏期间 GL 留在暖集里；此时发生的上下文丢失按「挂起」
   * 处理而不是消耗恢复预算去重建（见 createContextLossHandler）。
   */
  hidden: boolean;
}

export const rendererMeta = new WeakMap<object, RendererMeta>();

/**
 * WebGL 暖集（LRU，容量 [`WEBGL_WARM_CAPACITY`]）：最近隐藏的几个终端不销毁 GL，切回来
 * 只清一次图集。隐藏期间不绘制由 xterm 的 IntersectionObserver 门负责（元素不在文档里），
 * 留着的只是一个空闲上下文的显存。
 *
 * 只有**带活 GL** 的终端才在里面：canvas 计划 / 已降级 / 已挂起的不占名额。
 */
export const warmSet = createWarmSet<Terminal>(WEBGL_WARM_CAPACITY);

export function getOrCreateMeta(term: Terminal): RendererMeta {
  let meta = rendererMeta.get(term);
  if (!meta) {
    meta = {
      plan: 'canvas',
      state: { reloads: 0, lastReloadAt: 0 },
      suspended: false,
      lastHealAt: 0,
      fontHealAt: 0,
      hidden: false,
    };
    rendererMeta.set(term, meta);
  }
  return meta;
}

/**
 * 订阅 addon 的 onContextLoss 事件，返回原生订阅结果（IDisposable 或函数）。
 *
 * 形状归一化（design D7.7，2026-09-03 实测教训）：
 *  - 真实 WebglAddon（typings/addon-webgl.d.ts:18）：`onContextLoss: IEvent<void>`
 *    —— **本身就是可调用事件函数**，`addon.onContextLoss(cb)` 直接订阅；
 *  - 测试 fake / 历史形状：`{ event(cb) }` 事件对象。
 * 此前按后者硬编码 `ctxLoss?.event(...)`，对真实 addon 抛
 * `TypeError: ctxLoss?.event is not a function` → mount 失败 → 恒回退 Canvas
 * （GPU 开关形同虚设的根因，实测 2026-09-03 16:0x）。
 */
export function subscribeContextLoss(addon: WebglAddonLike, cb: () => void): unknown {
  const raw = (addon as unknown as { onContextLoss?: unknown }).onContextLoss;
  if (typeof raw === 'function') {
    return (raw as (cb: () => void) => unknown)(cb);
  }
  if (raw && typeof (raw as { event?: unknown }).event === 'function') {
    return (raw as { event: (cb: () => void) => unknown }).event(cb);
  }
  return undefined;
}
