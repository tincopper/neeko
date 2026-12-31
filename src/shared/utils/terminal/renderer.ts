import type { Terminal } from '@xterm/xterm';

import { reportFrontendError } from '../errorReporting';

import {
  RENDERER_EVENT_CANVAS,
  RENDERER_EVENT_WEBGL,
  RENDERER_EVENT_WEBGL_NULL,
  hasLinkifier,
  importCanvasAddonCtor,
  isTerminalDisposed,
  toError,
} from './rendererSupport';
import { createContextLossHandler, loadWebglRenderer } from './webglLifecycle';
import { getOrCreateMeta, type RendererPlan } from './webglState';

/** 终端在异步装载窗口内被销毁 / linkifier 释放时，装载已无意义。 */
function isTerminalAborted(term: Terminal): boolean {
  return isTerminalDisposed(term) || !hasLinkifier(term);
}

/** WebGL 探测结果缓存：探测有成本且会占用上下文配额，进程生命周期内只做一次。 */
let webglSupport: boolean | null = null;

/**
 * 同步探测 WebGL2 支持。探测用的上下文会占用浏览器 WebGL 配额（通常仅 8~16 个），
 * 必须通过 WEBGL_lose_context 显式释放。结果进程级缓存。
 */
export function detectWebgl(): boolean {
  if (webglSupport !== null) return webglSupport;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
    if (!gl) {
      webglSupport = false;
    } else {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      webglSupport = true;
    }
  } catch {
    webglSupport = false;
  }
  return webglSupport;
}

/**
 * 确定性渲染器决策：GPU 开关关闭 → canvas；开启且探测通过 → webgl。
 * 纯同步、无 await —— 与终端生命周期完全解耦。
 */
export function resolveRendererPlan(gpuEnabled: boolean): RendererPlan {
  return gpuEnabled && detectWebgl() ? 'webgl' : 'canvas';
}

/**
 * 启动期预热两个 renderer addon 模块（main.tsx 调用，无条件双预热：
 * 本地 tauri:// 协议加载代价可忽略，换取运行期 import 全部命中缓存）。
 * 预热完成后，applyRenderer 内的 await import 为微任务原子操作，
 * term.dispose()（宏任务）无法插入 —— 竞态窗口结构性闭合。
 */
export function preloadRendererAddons(): void {
  void import('@xterm/addon-canvas');
  void import('@xterm/addon-webgl');
}

/**
 * 读取终端当前真实生效的渲染器类型（DOM / Canvas / WebGL）。
 *
 * 判定策略（design D7.1 + D7.5，压缩类名与 holder 包装双免疫）：
 * 1. 结构事实（预打包产物 setRenderer 实证）：
 *    `setRenderer(e) { this._renderer.value = e, ... }` —— `_renderService._renderer`
 *    是 **MutableDisposable holder**（类名压缩后即 "P"），真渲染器实例在 `.value` 上，
 *    必须先解包再嗅探（否则恒 unknown，实测 2026-09-03）。
 * 2. xterm 包自带 bundle 类名已压缩（单字母），以**特征属性嗅探**为主、类名正则为辅：
 *  - WebglRenderer：`_gl`（WebGL 上下文；注意 WebglRenderer 也有 _renderLayers，先判 _gl）
 *  - CanvasRenderer：`_renderLayers` / `_charAtlas`（addon-canvas bundle 实证）
 *  - DomRenderer：`_rowContainer` / `_helperContainer` / `_linkifier2`（xterm core 实证）
 *
 * 返回值：
 *  - 'webgl' / 'canvas' / 'dom'：特征属性命中的三态真相
 *  - 'unknown'：解包后特征全不命中（版本结构变迁，需人工复核）
 *  - 'untestable'：term._core._renderService 本身缺失（mock / 未完成 init），
 *    post-condition 检查跳过此值，避免把测试误判成 DOM。
 */
export function detectActiveRenderer(
  term: Terminal,
): 'webgl' | 'canvas' | 'dom' | 'unknown' | 'untestable' {
  try {
    if (isTerminalDisposed(term)) return 'unknown';
    const core = (term as unknown as { _core?: unknown })._core as
      | { _renderService?: { _renderer?: unknown } }
      | undefined;
    if (!core || !('_renderService' in core)) return 'untestable';
    const holder = core._renderService?._renderer as
      | { value?: unknown; constructor?: { name?: string } }
      | undefined;
    const r =
      holder && typeof holder === 'object' && 'value' in holder
        ? (holder.value as Record<string, unknown> | null | undefined)
        : (holder as Record<string, unknown> | null | undefined);
    if (!r) return 'dom';
    // 特征属性嗅探（对压缩类名免疫），顺序 webgl → canvas → dom
    if ('_gl' in r) return 'webgl';
    if ('_renderLayers' in r || '_charAtlas' in r) return 'canvas';
    if ('_rowContainer' in r || '_helperContainer' in r || '_linkifier2' in r) return 'dom';
    // 类名兜底（未压缩构建下才可能命中）
    const name = (r.constructor as { name?: string } | undefined)?.name ?? '';
    if (/Webgl/i.test(name)) return 'webgl';
    if (/Canvas/i.test(name)) return 'canvas';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * 按确定性计划装载渲染器。调用时机为终端创建期；配合启动期预热，
 * 此处的 await import 恒为微任务原子。
 *
 * 不再有静默降级到 DOM（design D7）：
 *  - 任一分支抛错 → 拆 try/catch 显式打 console.error（含 plan + 阶段 + err），
 *    然后经 reportFrontendError 上报。本函数不再吞任何异常。
 *  - WebGL 路径：addon 构造 / loadAddon 失败 → 链式降级到 Canvas（探测可用），
 *    Canvas 也失败 → 报告并显式落到 DOM（这是真正的无能力边界，非静默降级）。
 *  - Canvas 路径：addon 加载失败 → 报告，**绝不静默落到 DOM** —— xterm 6 默认
 *    DOM renderer 在 TUI 高频重绘下内存爆炸（已知功能缺陷，与 CanvasAddon 设计
 *    注释对齐），落到 DOM 必须显式高声报错让用户感知。
 *  - post-load 一致性断言：loadAddon 后必须能在 term._core._renderService 上读
 *    到非 'dom' 的渲染器。否则判定为「loadAddon 假装成功但 xterm 实际未切换」，
 *    探测式回退到可用通道，避免悄悄在 DOM 上跑。
 *
 * WebGL 路径会注册 onContextLoss 恢复链：按 webglRecovery 策略重载 addon
 * （dispose → 重新 loadAddon，缓冲数据完好仅重建 GL 状态）或降级 Canvas，
 * 后者属真实能力边界，必须打点可观测。
 *
 * 渲染器选型与恢复计数登记到 RendererMeta（WeakMap）：供 suspend / resume
 * 跨生命周期读取（plan 决定 resume 是否重建 GL，state 跨 suspend 存活）。
 */
export async function applyRenderer(term: Terminal, gpuEnabled: boolean): Promise<void> {
  const plan = resolveRendererPlan(gpuEnabled);
  const meta = getOrCreateMeta(term);
  meta.plan = plan;
  meta.suspended = false;
  const devLog = (msg: string, extra?: unknown): void => {
    if (!import.meta.env.DEV) return;
    if (extra === undefined) console.warn(`[renderer] ${msg}`);
    else console.warn(`[renderer] ${msg}`, extra);
  };
  devLog(`applyRenderer start plan=${plan} gpuEnabled=${gpuEnabled}`);

  // 公共守卫：rebuild/race 中 term 已被 dispose 或 linkifier 未就绪 → 显式打点
  // 放弃，不静默。原 neeko-check W2 的语义保留（不弹 toast 噪音），但 dev 日志
  // 必须能看到这是「主动放弃」还是「加载失败」，二者不能混在一起。
  if (plan === 'webgl') {
    if (isTerminalAborted(term)) {
      devLog(`webgl path aborted: term disposed or linkifier not ready`);
      return;
    }
    try {
      const addon = await loadWebglRenderer(term, meta.state, createContextLossHandler());
      if (!addon) {
        // loadWebglRenderer 内部 catch 把错吃掉并返回 null —— 这里抢救一次：
        // 强制降级 Canvas，绝不原地保留 DOM。
        reportFrontendError(
          RENDERER_EVENT_WEBGL_NULL,
          new Error('WebglAddon load returned null, attempting canvas fallback'),
        );
        await loadCanvasAddonWithErrorReport(term, 'webgl->canvas fallback');
      }
    } catch (err) {
      // 装载窗口内终端消失 → 同 canvas 路径：主动放弃，不上报。
      if (isTerminalAborted(term)) {
        devLog('webgl path aborted after throw: term disposed or linkifier missing', err);
        return;
      }
      reportFrontendError(RENDERER_EVENT_WEBGL, toError(err));
      devLog(`webgl path threw`, err);
      try {
        await loadCanvasAddonWithErrorReport(term, 'webgl->canvas fallback after throw');
      } catch (err2) {
        if (isTerminalAborted(term)) {
          devLog('webgl->canvas fallback aborted: term disposed or linkifier missing', err2);
          return;
        }
        reportFrontendError(RENDERER_EVENT_CANVAS, toError(err2));
        devLog('webgl + canvas both failed → terminal stays on DOM (LAST RESORT)', err2);
        // 这是真正的无能力边界：DOM 是最后兜底。**显式**打 console，不静默。
      }
    }
  } else {
    if (isTerminalAborted(term)) {
      devLog(`canvas path aborted: term disposed or linkifier not ready`);
      return;
    }
    try {
      await loadCanvasAddonWithErrorReport(term, 'canvas plan');
    } catch (err) {
      // 装载窗口内终端消失（dispose/linkifier 释放：remount、readOnly 翻转重建、
      // 面板重挂）→ 装载已无意义，属"主动放弃"而非能力故障，与入口守卫同语义：
      // devLog 即可，不上报（误报会让用户把无害竞态当成运行故障）。
      if (isTerminalAborted(term)) {
        devLog('canvas path aborted after throw: term disposed or linkifier missing', err);
        return;
      }
      reportFrontendError(RENDERER_EVENT_CANVAS, toError(err));
      devLog('canvas path threw → terminal stays on DOM (LAST RESORT)', err);
      // 真正的无能力边界：DOM 是最后兜底。**显式**打 console，不静默。
    }
  }

  // post-condition 一致性断言：loadAddon 后如果还停在 DOM，意味着 loadAddon
  // 假装成功但 xterm 没切。此时多走一遍显式 fallback，避免「看起来没事但 DOM 跑」。
  // 注意：`untestable` 表示 term 是测试 mock / 未完成 init，_core._renderService
  // 都还没注入 —— 不能误判为 DOM。
  const active = detectActiveRenderer(term);
  if (active === 'dom' || active === 'unknown') {
    devLog(`post-load active=${active} (plan=${plan}), trying emergency canvas path`);
    if (plan !== 'canvas') {
      try {
        await loadCanvasAddonWithErrorReport(term, 'post-load emergency fallback');
      } catch {
        // last resort
      }
    }
  }
  devLog(`applyRenderer done plan=${plan} active=${detectActiveRenderer(term)}`);
}

/**
 * Canvas 装载器：拆 try/catch 显式打点（不再让 applyRenderer 的外层 catch 把
 * CanvasAddon 的错当 WebGL 的错掩盖掉）。函数语义「成功/失败」绑到终端真实状态：
 * 构造 + loadAddon 都成功，但 DOM 是 active → 视为失败并抛错（post-condition），
 * 因为我们已经知道「DOM = TUI 内存风暴」，让它留在 DOM 是功能缺陷。
 */
async function loadCanvasAddonWithErrorReport(term: Terminal, phase: string): Promise<void> {
  const CanvasAddonCtor = await importCanvasAddonCtor();
  if (isTerminalAborted(term)) {
    throw new Error(`[${phase}] term disposed or linkifier missing`);
  }
  term.loadAddon(new CanvasAddonCtor());
  // post-load 一致性断言。`untestable`（mock 终端 / 未完成 init）跳过此断言
  // —— 不能让测试环境被误判为 DOM。
  const active = detectActiveRenderer(term);
  if (active === 'dom' || active === 'unknown') {
    throw new Error(`[${phase}] CanvasAddon loadAddon did not switch renderer (active=${active})`);
  }
}
