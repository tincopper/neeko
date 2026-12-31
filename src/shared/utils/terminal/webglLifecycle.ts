import type { Terminal } from '@xterm/xterm';

import { reportFrontendError } from '../errorReporting';
import { planWebglRecovery, shouldHealWebgl, type WebglRecoveryState } from '../webglRecovery';

import {
  RENDERER_EVENT_RECOVERY,
  RENDERER_EVENT_RESUME,
  hasLinkifier,
  importCanvasAddonCtor,
  isTerminalDisposed,
  withImportContext,
} from './rendererSupport';
import {
  getOrCreateMeta,
  rendererMeta,
  subscribeContextLoss,
  toUnsubscribe,
  warmSet,
  webglAddons,
  type WebglAddonLike,
  type WebglRecoveryHandler,
} from './webglState';

type WebglAddonCtor = new (options?: unknown) => unknown;

async function importWebglAddonCtor(): Promise<WebglAddonCtor> {
  try {
    const mod = await import('@xterm/addon-webgl');
    if (typeof mod.WebglAddon !== 'function') {
      throw new Error("export 'WebglAddon' missing from @xterm/addon-webgl");
    }
    return mod.WebglAddon as unknown as WebglAddonCtor;
  } catch (err) {
    throw withImportContext('@xterm/addon-webgl', err);
  }
}

function newWebglAddon(Ctor: WebglAddonCtor): WebglAddonLike {
  return new Ctor({ customGlyphs: true }) as unknown as WebglAddonLike;
}

export function safeDisposeTerminal(term: Terminal): void {
  // 暖集是强引用：不摘除的话，已销毁的终端会一直占着一个暖集名额（它的 GL 配额也回不来）。
  // GL 也在这里显式释放 —— addon.dispose 只移除画布，驱动侧上下文要等 GC 才归还配额。
  warmSet.remove(term);
  disposeRegistration(term);
  try {
    term.dispose();
  } catch {
    // xterm dispose may throw when Canvas/WebGL addon restores DomRenderer with
    // already-disposed linkifier (this._linkifier2 undefined). Swallow — terminal
    // is already detached; failing to restore fallback renderer is harmless.
  }
}

/** 装载 WebGL addon、订阅 onContextLoss 恢复链并登记注册表；失败返回 null。 */
function mountWebglAddon(
  term: Terminal,
  addon: WebglAddonLike,
  onContextLoss: WebglRecoveryHandler,
  state: WebglRecoveryState,
): WebglAddonLike {
  const unsubscribe = toUnsubscribe(
    subscribeContextLoss(addon, () => {
      void onContextLoss(term, state);
    }),
  );
  term.loadAddon(addon as unknown as Parameters<Terminal['loadAddon']>[0]);
  webglAddons.set(term, { addon, unsubscribe });
  // 注册落定时它已经是隐藏态（渲染器装载晚于切走、或隐藏期间重建了模拟器）⇒ 直接进暖集，
  // 否则这个上下文会被当成「可见的」而不受暖集容量约束。
  if (rendererMeta.get(term)?.hidden) enterWarmSet(term);
  // P0-B 兜底：addon 已装载、但打包字体可能尚未就绪（P0-A gate 未覆盖的
  // 路径，如启动窗口已创建的终端）→ 注册字体就绪后的补 heal。
  registerFontsReadyHeal(term);
  return addon;
}

/**
 * P0-B 兜底：打包字体就绪后，对「就绪前已装载」的 WebGL 终端补一次图集自愈。
 *
 * 竞态来源：P0-A font gate 只覆盖创建路径；字体加载完成前已经 open + 装载
 * WebGL 的终端（启动窗口创建的常驻终端）图集首帧仍会锁死 fallback 字形。
 * 本函数在 addon 装载时（applyRenderer / reloadWebglAddon / resume 三路汇聚点
 * mountWebglAddon）检查字体状态：仍在加载 → fonts.ready 后补一次 heal
 * （clearTextureAtlas → 下次绘制用真实字形重栅格化）。
 *
 * 幂等安全：字体已就绪（status='loaded'）→ no-op；ready 已 resolve 时 then
 * 仍会执行但 heal 自带 30s 节流，重复无害；终端已 dispose → 跳过；jsdom/
 * 无 fonts 环境（typeof 守卫）→ no-op。
 */
function registerFontsReadyHeal(term: Terminal): void {
  const fonts = (typeof document !== 'undefined' ? document.fonts : undefined) as
    | { ready: Promise<unknown>; status: string }
    | undefined;
  if (!fonts?.ready || fonts.status === 'loaded') return;
  fonts.ready
    .then(() => {
      if (isTerminalDisposed(term)) return;
      healWebglRendererForFontsReady(term);
    })
    .catch(() => {
      // fonts.ready reject（罕见）：静默，交由其它恢复路径
    });
}

/** 建立 WebGL addon 的上下文丢失恢复链，并登记到注册表；返回该 addon。 */
export async function loadWebglRenderer(
  term: Terminal,
  state: WebglRecoveryState,
  onContextLoss: WebglRecoveryHandler,
): Promise<WebglAddonLike | null> {
  let WebglAddonCtor: WebglAddonCtor;
  try {
    WebglAddonCtor = await importWebglAddonCtor();
  } catch (err) {
    // 导入失败不在此打点：applyRenderer / resume / onContextLoss 的调用方
    // 都会把 null 转成显式降级 + reportFrontendError，避免重复上报。
    // 带模块名的错误走 devLog 路径由调用方观测（此处仅 console 便于 dev 排查）。
    console.error(err);
    return null;
  }
  try {
    // customGlyphs 是 WebglAddon 构造参数（非 Terminal 选项）：true = 块/框线/
    // Powerline 等走矢量 fillRect（连续实线，与 orca 一致）；false 则走字体字形，
    // JetBrains Mono 不满格 → 块内横向白缝（neeko 对照截图的差异根源，见 design D1）。
    return mountWebglAddon(term, newWebglAddon(WebglAddonCtor), onContextLoss, state);
  } catch (err) {
    // 构造/激活失败（典型：WebglRenderer 构造期 getContext('webgl2') 返回 null、
    // shader 编译失败、linkifier 竞态）。此前静默 return null 是观测盲区
    // （design D7.6）：toast 只报 null，真实 throw 原因必须落到 console 才能定性。
    console.error('[renderer] WebglAddon construct/activate failed:', err);
    return null;
  }
}

/**
 * 清图集 + 强制重绘（design D3）：clearTextureAtlas 只失效图集，不保证重画；
 * xterm 的暂停渲染门（IntersectionObserver 未相交）会吞掉被动重绘 → stale 帧
 * 残留看起来仍像乱码。refresh 是 best-effort：抛错吞掉但 clear 已成功时
 * 仍返回 true（由调用方推进时间戳，避免下个边界重复清图集）。
 */
function clearAtlasAndRefresh(term: Terminal, addon: WebglAddonLike): boolean {
  try {
    addon.clearTextureAtlas?.();
  } catch {
    // 图集尚未初始化或 addon 已失效：返回 false，调用方不推进时间戳 → 下个边界重试
    return false;
  }
  try {
    term.refresh(0, term.rows - 1);
  } catch {
    // 暂停门/已 dispose 等：重绘尽力而为，不影响本次自愈记账
  }
  return true;
}

/**
 * WebGL 图集自愈（attach 路径）：DOM 移动（tab 切换 attach/detach）后纹理
 * 图集与旧画布失同步 → 字符错乱/中文断裂成方块。语义精确修复 = 失效图集
 * （下次绘制重栅格化）+ 强制整屏重绘（防 stale 帧残留），成本远低于重建 GL。
 *
 * 幂等安全：非 WebGL 终端无 addon 注册项 → 静默返回；抛错（图集未初始化）
 * 不推进时间戳 → 下个 attach 重试。
 *
 * 节流（30s 窗口）：高频 tab 切换的重复 clear 无实质收益；只约束「图集失效」，
 * 不约束 resumeWebglRenderer（重建渲染器，语义不同）。`force` 跳过节流 —— 给「GL 是旧的、
 * 但 DOM 刚移动过」的路径用（[ `showWebglRenderer` ] 从暖集切回）：那里没有「每次切回都是
 * 新图集」这层保护。
 */
function healWithThrottle(
  term: Terminal,
  timestampField: 'lastHealAt' | 'fontHealAt',
  force: boolean,
): void {
  const addon = webglAddons.get(term)?.addon;
  if (!addon?.clearTextureAtlas) return;
  const meta = getOrCreateMeta(term);
  if (!force && !shouldHealWebgl(meta[timestampField], Date.now())) return;
  // 成功自愈才推进节流时间戳；失败 → 下个 attach 重试
  if (clearAtlasAndRefresh(term, addon)) meta[timestampField] = Date.now();
}

export function healWebglRenderer(term: Terminal, options: { force?: boolean } = {}): void {
  healWithThrottle(term, 'lastHealAt', options.force ?? false);
}

/**
 * P0-B 字体兜底 heal（design D4）：与 attach-heal 语义相同，但走独立
 * fontHealAt 节流戳 —— fonts.ready 落在 attach 30s 窗口内是常态（启动期
 * 常驻终端），共用戳会被吞掉，首帧锁死的 fallback 字形永远补不回来。
 */
function healWebglRendererForFontsReady(term: Terminal): void {
  healWithThrottle(term, 'fontHealAt', false);
}

/**
 * GL 上下文显式释放（对齐 orca disposeWebgl，design D4-5）：xterm 的
 * addon.dispose 只移除画布，Windows/ANGLE 下驱动上下文会滞留到 GC ——
 * 快速切 tab 极易撞上 Chromium 活跃上下文配额。loseContext + canvas
 * 清零令配额立即归还。读 addon 私有 _renderer，全程 try/catch，
 * 结构对不上（mock/未来版本）则跳过，不阻塞 suspend。
 */
function releaseGlContext(addon: WebglAddonLike): void {
  try {
    const internals = addon as unknown as {
      _renderer?: {
        _gl?: { getExtension?: (name: string) => { loseContext?: () => void } | null };
        _canvas?: { width: number; height: number };
      };
    };
    internals._renderer?._gl?.getExtension?.('WEBGL_lose_context')?.loseContext?.();
    const canvas = internals._renderer?._canvas;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    // teardown 不得阻塞回退：静默，配额靠 dispose + GC 兜底
  }
}
/**
 * 取出并注销终端的 WebGL 注册：显式退订 onContextLoss（不再依赖
 * addon.dispose 的隐式清理，neeko-check W1）→ 释放 GL 上下文 →
 * dispose addon。幂等：无注册项 → 返回 null，调用方 no-op。
 */
function disposeRegistration(term: Terminal): WebglAddonLike | null {
  const reg = webglAddons.get(term);
  if (!reg) return null;
  webglAddons.delete(term);
  try {
    reg.unsubscribe?.();
  } catch {
    // 退订失败（罕见）：继续走 dispose 兜底清理
  }
  releaseGlContext(reg.addon);
  try {
    reg.addon.dispose();
  } catch {
    // addon dispose 的 linkifier 竞态：吞掉，注册表照常清除
  }
  return reg.addon;
}

/**
 * 终端 WebGL 上下文挂起：立即销毁 GL、释放配额（Chromium/WKWebView 上限约 8~16，多 tab
 * 累积正是 context-loss 的系统性源头）。注销链路经 disposeRegistration 统一收口
 * （退订 + 放配额 + dispose）；终端缓冲数据完好，下次可见经 resumeWebglRenderer 重建。
 *
 * tab 切走**不再**直接走这里（走 [ `hideWebglRenderer` ] 进暖集）；这里是暖集容量满时的
 * 逐出，以及隐藏期间上下文丢失后的收尾。
 *
 * 幂等安全：Canvas 计划终端 / 已 degrade 终端无 addon 注册项 → no-op。
 */
export function suspendWebglRenderer(term: Terminal): void {
  // 挂起 = 离开暖集（没有 GL 可暖了）。
  warmSet.remove(term);
  if (!disposeRegistration(term)) return;
  const meta = rendererMeta.get(term);
  if (meta) meta.suspended = true;
}

/** 进暖集；容量已满则挂起最久未隐藏的那个，把配额让出来。 */
function enterWarmSet(term: Terminal): void {
  for (const evicted of warmSet.touch(term)) suspendWebglRenderer(evicted);
}

/**
 * 终端转入隐藏（tab 切走 → TerminalViewBase cleanup）。GL **不立即销毁**，进暖集 ——
 * 切回来只是把元素放回文档，上下文、shader、图集都还在，省掉一次完整的上下文重建。
 * 容量由 [`WEBGL_WARM_CAPACITY`] 封顶，超出的最久未隐藏者在这里被挂起（同 suspend）。
 *
 * 还没有 GL 可留时只记下「隐藏」这个事实：canvas 计划 / 已降级 / 已挂起的终端无事可做；
 * 渲染器仍在装载的（隐藏期间重建模拟器）会在注册落定时由 mountWebglAddon 补进暖集。
 */
export function hideWebglRenderer(term: Terminal): void {
  getOrCreateMeta(term).hidden = true;
  if (!webglAddons.has(term)) return;
  enterWarmSet(term);
}

/**
 * 终端重新可见（tab 切回 → attach）。
 *
 * - 在暖集里：GL 还在，不重建；但**强制**清一次图集并整屏重绘 —— 元素刚被移回文档，
 *   这正是 attach-heal 要防的「DOM 移动后纹理失同步」，且暖集路径上没有「每次切回都是
 *   新图集」这层保护，所以不受 30s 节流。
 * - 不在暖集里（被逐出 / 隐藏中丢了上下文 / 从未暖过）：走 resume 重建。
 *
 * canvas 计划 / 未装载渲染器的终端：no-op。
 */
export function showWebglRenderer(term: Terminal): void {
  const meta = rendererMeta.get(term);
  if (!meta) return;
  meta.hidden = false;
  if (warmSet.remove(term)) {
    healWebglRenderer(term, { force: true });
    return;
  }
  void resumeWebglRenderer(term);
  healWebglRenderer(term);
}

/**
 * 终端重新可见（tab 切回 → attach）时恢复 WebGL 渲染器：suspended 且
 * plan=webgl → 重新装载 WebglAddon 并重建 onContextLoss 恢复链；canvas 计划
 * / 未 suspend / 终端已 dispose → no-op（分别由 heal 路径或重建流程覆盖）。
 *
 * 竞态防护：resume 的 await import 命中 preloadRendererAddons 预热缓存 →
 * 微任务原子，cleanup 的 dispose（宏任务）无法插入 —— 结构性闭合（与
 * applyRenderer 同款设计）；装载前 isTerminalDisposed 守卫挡住重建竞态。
 *
 * 恢复计数：state 挂 RendererMeta，跨 suspend 存活 —— reloads/lastReloadAt
 * 不因 tab 切换清零，防「suspend 重置计数 → 无限重载」风暴放大器。
 *
 * 失败兜底：resume 失败（模块加载失败 / loadAddon 抛错）→ 显式降级 Canvas
 * （避免落回 xterm 默认 DOM renderer —— TUI 高频重绘下内存风暴的根源），
 * 真实能力边界必须打点可观测。
 */
export async function resumeWebglRenderer(term: Terminal): Promise<void> {
  const meta = rendererMeta.get(term);
  if (!meta || !meta.suspended) return;
  if (meta.plan !== 'webgl') return;
  if (isTerminalDisposed(term)) return;
  meta.suspended = false;
  const addon = await loadWebglRenderer(term, meta.state, createContextLossHandler());
  if (addon) return;
  reportFrontendError(
    RENDERER_EVENT_RESUME,
    new Error('WebGL renderer resume failed, falling back to canvas renderer'),
  );
  try {
    const CanvasAddonCtor = await importCanvasAddonCtor();
    if (!isTerminalDisposed(term) && hasLinkifier(term)) term.loadAddon(new CanvasAddonCtor());
  } catch (err) {
    // 双失败：下一 attach / onContextLoss 重新决策。design D7.6：真实 throw
    // 落 console（否则 webgl resume + canvas fallback 双双失败时完全不可见）。
    console.error('[renderer] resume canvas fallback failed:', err);
  }
}

/**
 * 在真实终端上执行一次「addon 重载」：经 disposeRegistration 统一注销旧
 * 注册（退订旧恢复链 + 放配额 + dispose），再装载新 WebglAddon —— 命中
 * preloadRendererAddons 的模块缓存 → 微任务原子，dispose 宏任务无法插入
 * 竞态窗口。返回新 addon；任一步失败静默返回 null（注册表已清，交由
 * 下一次事件决策）。
 */
async function reloadWebglAddon(
  term: Terminal,
  onContextLoss: WebglRecoveryHandler,
  state: WebglRecoveryState,
): Promise<WebglAddonLike | null> {
  disposeRegistration(term);
  let WebglAddonCtor: WebglAddonCtor;
  try {
    WebglAddonCtor = await importWebglAddonCtor();
  } catch (err) {
    console.error(err);
    return null;
  }
  try {
    return mountWebglAddon(term, newWebglAddon(WebglAddonCtor), onContextLoss, state);
  } catch (err) {
    // 构造/loadAddon 失败：注册表已清（design D6），交由下一次事件重新决策。
    // design D7.6：真实 throw 必须落 console，否则 context-loss 恢复链的失败不可定性。
    console.error('[renderer] WebglAddon reload failed:', err);
    webglAddons.delete(term);
    return null;
  }
}

/**
 * onContextLoss 恢复决策处理器工厂：从 applyRenderer 局部闭包提取为
 * 可复用工厂 —— suspend → resume 后新 addon 需重建订阅，而恢复计数
 * （reloads / lastReloadAt）必须继续累积在同一个 RendererMeta.state 上，
 * 否则每次 tab 切换都会「重置重载上限」→ 无限 reload 风暴。
 *
 * degrade 语义（借鉴 orca context-loss latch 的 P1 前置登记）：降级 Canvas
 * 时打点；本阶段 degrade 后不主动回 WebGL（保持现状）。
 */
export function createContextLossHandler(): WebglRecoveryHandler {
  return async (t) => {
    const meta = getOrCreateMeta(t);
    if (meta.hidden) {
      // 隐藏期间的丢失多半是配额逐出（WebKit 优先挑不可见的画布）：不算恢复预算，也不在
      // 没人看的时候重建上下文 —— 直接挂起，下次可见时 resume。
      suspendWebglRenderer(t);
      return null;
    }
    const action = planWebglRecovery(meta.state, Date.now());
    if (action.kind === 'degrade') {
      reportFrontendError(
        RENDERER_EVENT_RECOVERY,
        new Error('WebGL context lost, falling back to canvas renderer'),
      );
      // 失效的 WebGL 注册一并注销（退订 + 放配额 + dispose），否则 heal 会
      // 继续打在废 addon 上，且 suspend 会重复 dispose（见 degrade 清理测试）
      disposeRegistration(t);
      try {
        const CanvasAddonCtor = await importCanvasAddonCtor();
        t.loadAddon(new CanvasAddonCtor());
      } catch {
        // 降级失败：下一 onContextLoss 重新决策，静默
      }
      return null;
    }
    const next = await reloadWebglAddon(t, createContextLossHandler(), meta.state);
    if (next) {
      meta.state.reloads += 1;
      meta.state.lastReloadAt = Date.now();
    }
    return next;
  };
}
