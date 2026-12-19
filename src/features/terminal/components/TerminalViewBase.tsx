import { emit, listen } from '@tauri-apps/api/event';
import { Terminal } from '@xterm/xterm';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { observeContainerSize } from '@/shared/utils/containerObserver';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import { safeUnlisten } from '@/shared/utils/safeUnlisten';
import { createScrollIdleTag, type ScrollIdleTag } from '@/shared/utils/scrollAutoHide';
import { hideWebglRenderer, showWebglRenderer } from '@/shared/utils/terminal';
import { terminalClosedEvent, terminalInputEvent } from '@/shared/utils/terminalEvents';
import { buildMonoStack, resolveTerminalLineHeight } from '@/shared/utils/typography';

import { drainTerminal, drainTerminalWait } from '../api/terminalApi';
import {
  createTerminalDrainTransportScheduler,
  type TerminalDrainControl,
} from '../api/terminalDrainMultiplex';
import type { TerminalStrategy, CacheEntry } from '../strategies/types';
import { scheduleAgentAutoLaunch } from '../utils/agentAutoLaunch';
import { createFitScheduler, type FitScheduler } from '../utils/fitScheduler';
import { attachLiveSession } from '../utils/sessionAttach';
import { installTerminalReporting } from '../utils/sessionTitleReporter';

import { bindEmulator, createTerminalEmulator, rebuildTerminalEmulator } from './terminalEmulator';
import TerminalScrollToBottom from './TerminalScrollToBottom';
import TerminalTurnOverlay, { type TurnView } from './TerminalTurnOverlay';

/**
 * 哨兵重建冷却闸：同一组件两次模拟器重建的最小间隔。防止「重建后再次
 * 触发 → 无限重建风暴」（每次重建含 WebGL 上下文创建，风暴会拖死共享
 * WebContent 的渲染管线 —— 全部 tab 一起黑屏的放大器）。
 */
const TERMINAL_REBUILD_COOLDOWN_MS = 30000;

interface TerminalViewBaseProps {
  strategy: TerminalStrategy;
  tabAgentId: string | null;
  activeTabId: string | null;
  taskCommand?: string | null;
  /** 「agent TUI 起来后把这段文本作为第一条消息打进去」（一次性；协议见 `agentAutoLaunch`）。 */
  initialPrompt?: string | null;
  /** 初始消息已投递（宿主据此把 tab 上的那份清掉，避免重挂载时再发一次）。 */
  onInitialPromptConsumed?: () => void;
  taskConfigId?: string | null;
  taskRebuildKey?: number;
  /**
   * PTY 创建成功后回调一次，参数是后端铸造的 session id。
   *
   * 它写进 `TerminalTabData.ptySessionId` —— 侧栏会话行与 tab 之间的**唯一映射键**
   * （侧栏来自注册表，不依赖打开的 tab）。终点由上层决定（本组件不碰 editor store）。
   */
  onSessionCreated?: (sessionId: string) => void;
  /** 已有且仍活着的 PTY 会话 id（关 tab 时选了「后台运行」）：接回它，不新建。 */
  attachSessionId?: string | null;
  /** 纯 shell 恢复目标（旧 `sessionId`）；按 cacheKey 重建，不锁组件实例（切 tab 不串味）。 */
  resumeFrom?: string | null;
}

export default React.memo(function TerminalViewBase({
  strategy,
  tabAgentId,
  taskCommand,
  initialPrompt,
  onInitialPromptConsumed,
  taskConfigId,
  taskRebuildKey = 0,
  onSessionCreated,
  attachSessionId = null,
  resumeFrom = null,
}: TerminalViewBaseProps) {
  const { cacheKey, fontSize, fontFamily: fontFamilyProp } = strategy;

  const wrapperRef = useRef<HTMLDivElement>(null);
  const currentKeyRef = useRef<string | null>(null);
  const currentTermRef = useRef<Terminal | null>(null);
  const strategyRef = useRef(strategy);
  strategyRef.current = strategy;
  // 事件出口读 ref 而不是进依赖：`onSessionCreated` 的身份随宿主的 useCallback 变，
  // 而会话身份（cacheKey）没变 —— 进依赖会让「宿主换了回调」等于「把会话重建一次」。
  const onSessionCreatedRef = useRef(onSessionCreated);
  onSessionCreatedRef.current = onSessionCreated;
  const [rebuildCount, setRebuildCount] = useState(0);
  const [turnView, setTurnView] = useState<TurnView>('connecting');
  const [isAtBottom, setIsAtBottom] = useState(true);
  // 滚动空闲标记：停止滚动 3s 后给壳层挂 `.scroll-idle`，让 xterm 自绘滚动条淡出
  //（xterm 自己只在指针移出滚动区时隐藏，指针停在终端里就永远可见）。
  const scrollIdleRef = useRef<ScrollIdleTag | null>(null);
  useEffect(() => {
    const tag = createScrollIdleTag();
    scrollIdleRef.current = tag;
    return () => {
      tag.dispose();
      scrollIdleRef.current = null;
    };
  }, []);
  // 调度器句柄：**按 effect 实例归属**（每 cacheKey 一份），绝不挂组件级 ref。
  // 挂组件级会让去重基线跨 tab 存活——上一个 tab 的 lastFit 尺寸被新 tab 继承，
  // 新 tab 的首次 PTY 同步被早退闸吃掉（格式混乱的根因，见 fitScheduler.ts 不变式）。
  const schedulerRef = useRef<FitScheduler | null>(null);
  // 哨兵重建冷却时间戳：跨 effect 重跑存活（rebuild 会触发 effect 重入，
  // 局部变量冷却会被重置导致风暴）。
  const lastRebuildAtRef = useRef(0);

  /** 统一 resize 入口：由 fitScheduler 承担 RAF 合帧 / trailing / 去重 / pending 重试。 */
  const scheduleFit = useCallback(() => {
    schedulerRef.current?.scheduleFit();
  }, []);

  const handleScrollToBottom = useCallback(() => {
    const term = currentTermRef.current;
    if (!term) return;
    term.scrollToBottom();
    term.focus();
  }, []);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const {
      cache,
      rebuildCallbacks,
      wrapperRefs,
      fontSize: fontSizeVal,
      fontFamily: fontFamilyVal,
      gpuAccel: gpuAccelVal,
      setupFileLinks: setupFileLinksVal,
      createSession: createSessionVal,
      agentDelayMs: agentDelayMsVal,
      onSessionReady: onSessionReadyVal,
      outputFilter: outputFilterVal,
    } = strategyRef.current;

    currentKeyRef.current = cacheKey;
    setTurnView('connecting');

    // 每个 cacheKey 一份调度器实例：去重基线随实例生死而重置 —— 切 tab 必然
    // 新建（从零收敛，不可能继承上一个终端的同步历史）。这是「去重状态按
    // 终端归属」这一不变式的落地处。
    schedulerRef.current = createFitScheduler({
      getEntry: () => {
        const key = currentKeyRef.current;
        if (!key) return null;
        return strategyRef.current.cache.get(key) ?? null;
      },
      resize: (sessionId, cols, rows) => strategyRef.current.resize(sessionId, cols, rows),
    });

    rebuildCallbacks.set(cacheKey, () => {
      if (currentKeyRef.current === cacheKey) setRebuildCount((c) => c + 1);
    });
    if (wrapperRef.current) {
      wrapperRefs.set(cacheKey, wrapperRef.current);
    }

    const attach = (entry: CacheEntry) => {
      if (!wrapper.contains(entry.element)) {
        wrapper.appendChild(entry.element);
      }
      // attach 触发源（2）：统一经 scheduleFit 合帧，避免与 RO 竞态
      scheduleFit();
      // WebGL：在暖集里（最近切走的几个终端）GL 还在 —— 只强制清一次图集重绘，不重建；
      // 被逐出 / 丢了上下文的走 resume 重建 + 恢复链；终端始终在页面的只是 heal（30s 节流）。
      // 细节见 shared/utils/terminal 的 showWebglRenderer。
      showWebglRenderer(entry.term);
      requestAnimationFrame(() => {
        if (currentKeyRef.current !== cacheKey) return;
        entry.term.focus();
      });
    };

    const detachAll = () => {
      while (wrapper.firstChild) wrapper.removeChild(wrapper.firstChild);
    };

    detachAll();

    // Task rebuild guard: destroy stale task cache when rebuildKey bumps
    if (taskCommand && taskRebuildKey > 0) {
      const stale = cache.get(cacheKey);
      if (stale && stale.sessionId === null) {
        cache.delete(cacheKey);
      }
    }

    let scrollDisposable: { dispose: () => void } | undefined;
    // 输入捕获器只在会话创建分支构造；`Terminal` 实例跨 mount 存活（终端缓存），
    // 这里不重复订阅，避免 reattach 时产生第二份首行上报。
    // 字体门闩等待期间的卸载标记：cleanup 置 true，async 创建续体据此放弃
    // （await 是宏任务间隙，React 卸载/rebuild 可在此期间发生 → 防幽灵终端
    // 在已 detach 的 wrapper 上 open + 覆盖 cache entry）。
    let cancelled = false;

    const existingCache = cache.get(cacheKey);
    if (existingCache) {
      setTurnView(existingCache.sessionId ? 'ready' : 'connecting');
      attach(existingCache);
      // 切回隐藏终端：恢复即时拉取 —— 隐藏期间后端按时延预算攒下的输出立即放行。
      existingCache.drainControl?.show();
      currentTermRef.current = existingCache.term;
      scrollDisposable = existingCache.term.onScroll(() => {
        setIsAtBottom(
          existingCache.term.buffer.active.viewportY >= existingCache.term.buffer.active.baseY,
        );
        scrollIdleRef.current?.reveal(wrapperRef.current);
      });
      // 复用的终端：session id 在 entry 上（输入控制器与捕获器也随 entry 存活）。
    } else {
      // 模拟器构造（字体门闩 → Terminal + addon → 挂进 wrapper → open → 渲染器 → 文件链接）
      // 在 `terminalEmulator.ts`。字体门闩是一个 await：期间组件卸载 / 切走 ⇒ `shouldAbort`
      // ⇒ 什么都不建（防幽灵终端在已 detach 的 wrapper 上 open + 覆盖 cache entry）。
      void (async () => {
        const emulator = await createTerminalEmulator({
          fontSize: fontSizeVal,
          fontFamily: fontFamilyVal,
          gpuAccel: gpuAccelVal,
          setupFileLinks: setupFileLinksVal,
          host: wrapper,
          shouldAbort: () => cancelled,
        });
        if (!emulator) return;
        const { term, fitAddon, element } = emulator;
        fitAddon.fit();

        currentTermRef.current = term;
        scrollDisposable = term.onScroll(() => {
          setIsAtBottom(term.buffer.active.viewportY >= term.buffer.active.baseY);
          scrollIdleRef.current?.reveal(wrapperRef.current);
        });

        const entry: CacheEntry = {
          term,
          fitAddon,
          element,
          sessionId: null,
          attached: false, // 探针之后确定（见下）
          unlisten: null,
          inputController: null,
          drainControl: null,
          writePipeline: null,
        };
        cache.set(cacheKey, entry);

        try {
          // 接回活着的会话（后台运行中）。**attach-only**：调用方给出 `attachSessionId`
          // 就是「只要那一条，不要替代品」，探针说它已结束 ⇒ 诚实失败，**不新建**。
          // 新建出来的会是一条没有团队 MCP 端点 / 凭证 / 隔离配置目录的裸 CLI，
          // 而用户以为打开的是那个成员的会话（且它带着队长 preamble 却调不到 `team_*`）。
          const attached = attachSessionId
            ? await attachLiveSession(attachSessionId, term.cols, term.rows)
            : null;
          if (attachSessionId && attached === null) {
            if (cancelled || currentKeyRef.current !== cacheKey) return;
            // 早退点：不建会话、不订阅 drain、不自动拉起 agent（没有会话可投递）。
            // `entry.sessionId` 保持 null ⇒ 销毁路径的 closeSession 前提不成立，
            // 不会去关一条不属于自己的会话。
            setTurnView('attach-failed');
            return;
          }
          entry.attached = attached !== null; // 借看：销毁时不得 close（会 kill 掉队长）
          const sessionId =
            attached ??
            (await createSessionVal(term.cols, term.rows, {
              command: taskCommand ?? undefined,
              configId: taskConfigId ?? undefined,
              agentId: tabAgentId,
              resumeFrom: resumeFrom ?? undefined,
            }));

          if (currentKeyRef.current !== cacheKey) return;
          entry.sessionId = sessionId;
          setTurnView('ready');
          onSessionReadyVal?.();
          onSessionCreatedRef.current?.(sessionId);

          // taskCommand / 接回既有会话时跳过 auto-launch；动作本体见 `utils/agentAutoLaunch`。
          const outputActivity = { last: 0 };
          if (tabAgentId && !taskCommand && !attached) {
            scheduleAgentAutoLaunch({
              agentId: tabAgentId,
              sessionId: () => entry.sessionId,
              initialPrompt,
              onInitialPromptConsumed,
              delayMs: agentDelayMsVal,
              outputActivity,
            });
          }

          // 写流水线卡死的自愈：**只换模拟器，PTY 会话不动**。卡死说明坏的是渲染这一侧
          // （xterm / WebView），不是进程 —— 关掉 PTY 再建一条新会话对跑着任务的 agent 是
          // 毁灭性的。隐藏期间（tab 切走）同样有效：哨兵挂在条目的流水线上，自愈后进程照跑。
          const rebuildTerminal = (): void => {
            // 冷却闸：风暴防护。冷却期内放弃本次自愈（流水线仍卡着的话会按同样节奏再报）。
            const now = Date.now();
            if (now - lastRebuildAtRef.current < TERMINAL_REBUILD_COOLDOWN_MS) {
              console.warn('[Terminal] emulator rebuild skipped (cooldown)', cacheKey);
              return;
            }
            lastRebuildAtRef.current = now;
            void rebuildTerminalEmulator(
              entry,
              // 建新模拟器要过字体门闩：期间条目可能已被销毁 / 被新条目取代。
              () => strategyRef.current.cache.get(cacheKey) === entry,
              {
                fontSize: fontSizeVal,
                fontFamily: fontFamilyVal,
                gpuAccel: gpuAccelVal,
                setupFileLinks: setupFileLinksVal,
              },
              // 视图还挂在这个条目上 ⇒ 重挂（cleanup 里的 refs / 订阅还指着旧终端）。
              () => rebuildCallbacks.get(cacheKey)?.(),
            ).catch((err) => reportFrontendError('terminal.emulatorRebuild', err));
          };

          // credit-pull 输出协议（内存治理）：后端把 PTY 输出汇入有界 SessionDrain，前端经
          // 全局多路复用 long-poll 拉取（T8；invoke 走 custom protocol fetch，零 eval 零克隆）；
          // parse 回调经 onWriteDigested 续拉。方案与取舍见任务 08-25 / T6 / T8 的 design.md。
          let drainScheduler: TerminalDrainControl | null = null;
          // 终端 I/O 只上报「用户提交过输入」这一活动事实；标题来自改名 / hook /
          // conversation 缓存，不经终端（源隔离，见 `sessionTitleReporter`）。
          const reporting = installTerminalReporting({ getSessionId: () => entry.sessionId });
          // 输出 / 输入两侧接线。**必须先于 drain 调度器**：调度器的 `write` 经
          // `entry.writePipeline` 间接读，晚一步接上的话先到的输出会落空（丢字节）。
          bindEmulator(entry, {
            outputFilter: outputFilterVal,
            onOutputActivity: () => {
              outputActivity.last = Date.now();
            },
            onDigested: () => drainScheduler?.onWriteDigested(),
            onStalled: () => {
              console.error('[Terminal] write pipeline stalled, rebuilding emulator', sessionId);
              rebuildTerminal();
            },
            // 每次提交都上报：置位可见性 + 清权威状态门，行文本的去向由后端按会话类型裁决。
            // **只在这条路径上报**：自动启动 agent 的命令走 `emit(...)` 直写，不经过这里。
            sendInput: (text: string) => {
              if (!entry.sessionId) return;
              const bytes = Array.from(new TextEncoder().encode(text));
              // 静默豁免：终端输入，尽力而为，失败无需上报
              emit(terminalInputEvent(entry.sessionId), bytes).catch(() => {});
              reporting.reportUserInput(text);
            },
          });

          const scheduler = createTerminalDrainTransportScheduler({
            sessionId,
            drain: drainTerminal,
            drainWait: drainTerminalWait,
            // 走 entry 上的流水线引用：切回复用 existingCache 时调度器不重建，仍指向同一流水线。
            write: (chunk) => entry.writePipeline?.write(chunk),
            pendingWrites: () => entry.writePipeline?.pendingWrites() ?? 0,
          });
          drainScheduler = scheduler;
          // 可见性控制面挂在 cache entry 上，供复用 existingCache 的重挂路径使用。它只调时延、
          // 不停止消费 —— 隐藏终端为什么必须继续消费见 cleanup 处的不变式说明。
          entry.drainControl = { hide: () => scheduler.hide(), show: () => scheduler.show() };

          // 会话自然退出（shell exit）后后端已移除 drain 条目并 close：
          // 挂起的 drainWait 得 NotFound 自停；dispose 幂等收口，closed 后
          // 无数据可拉，注销绝对安全。
          const rawUnlistenClosed = await listen(terminalClosedEvent(sessionId), () => {
            scheduler.dispose();
          });
          const unlistenClosed = safeUnlisten(rawUnlistenClosed);

          // 调度器注销挂到 entry.unlisten 槽位：terminalCache 销毁/重建统一经
          // entry.unlisten?.() 清理，幂等安全。closed 与 Tauri 事件表一并收口，避免残留死闭包。
          // 活动上报无需解绑：它不订阅任何东西（OSC 标题已从生产者集合里删除）。
          entry.unlisten = () => {
            scheduler.dispose();
            unlistenClosed();
          };

          // session-ready 触发源（3）：统一经 scheduleFit
          scheduleFit();
          requestAnimationFrame(() => {
            if (currentKeyRef.current !== cacheKey) return;
            term.focus();
          });
        } catch (err) {
          if (cancelled || currentKeyRef.current !== cacheKey) return;
          setTurnView('ready');
          term.write(`\x1b[31mFailed to connect: ${err}\x1b[0m\r\n`);
        }
      })();
    }

    // ── ResizeObserver 断自激改造 ─────────────────────────────────────
    // 共享 guarded 形态见 shared/utils/containerObserver（原先是本文件手抄的
    // contentRect + rAF 副本，与 TaskConsoleOutput 各一份）：fit() 改写 canvas
    // 尺寸又被 RO 观测到 → 无条件 fit 形成反馈环（WebKit 布局风暴 + Jetsam 实锤）。
    // 统一入口 scheduleFit：
    //   - contentRect 守卫（<1px 忽略）由 containerObserver 承担
    //   - scheduleFit 内：RAF 合帧 + 120ms trailing 兜底 + 已同步去重 + 失败 pending 重试
    // 四触发源（RO/attach/字体/session-ready）均经此入口。
    const containerObserver = observeContainerSize({ onResize: () => scheduleFit() });
    containerObserver.observe(wrapper);

    return () => {
      cancelled = true;
      schedulerRef.current?.dispose();
      schedulerRef.current = null;
      containerObserver.disconnect();
      // 切走 = 隐藏：**不拆流水线、不停 stall 哨兵**。复用 existingCache 的重挂路径不重建
      // 长轮询调度器，write 回调经 entry.writePipeline 继续工作；哨兵留着是因为隐藏期间
      // 渲染侧同样可能卡死，而自愈只换模拟器、不动会话 —— 隐藏的终端也该自己好起来。
      const staleEntry = strategyRef.current.cache.get(cacheKey);
      // 隐藏终端**必须继续消费**（无损不变式）：xterm 的屏幕是对完整字节流的 fold，而 agent TUI
      // 只做差量重绘 —— 少一段字节，屏幕就与它的模型永久错位（内容重叠、局部不再更新）；切回时
      // fit 发的 resize 尺寸未变、不产生 SIGWINCH，TUI 不会整屏重绘，只有手动拖拽改尺寸才自愈。
      // 所以这里既不暂停 drain，也不切分离态（分离态 = 丢最旧字节，只属于 `destroyCache(keepSession)`
      // 的「关 tab 后台运行」）。隐藏只降时延：`hide()` 让后端按时延预算批量放行；不绘制由下面的
      // WebGL suspend 与 xterm 的可见性门承担。
      staleEntry?.drainControl?.hide();
      // WebGL 转入隐藏（tab 切走 / 组件卸载）：进 LRU 暖集而不是立刻销毁 —— 最近几个终端的
      // 上下文留着，切回不必重建；容量封顶，超出的最久未隐藏者在那里被挂起（释放配额）。
      // term 缓冲完好。隐藏期间不绘制由 xterm 的可见性门负责（元素不在文档里）。
      const termToHide =
        staleEntry?.term ?? (currentKeyRef.current === cacheKey ? currentTermRef.current : null);
      if (termToHide) hideWebglRenderer(termToHide);
      detachAll();
      rebuildCallbacks.delete(cacheKey);
      wrapperRefs.delete(cacheKey);
      scrollDisposable?.dispose();
      currentTermRef.current = null;
    };
    // 这个 effect 的依赖**只能是会话身份**（cacheKey / 任务 / agent / 接回目标 / 重建计数）：
    // 依赖里每多一个瞬态值，那个值一变就把可见终端的 WebGL 挂起再重建一遍。
    // - 字体：独立 effect（见下）—— xterm 支持运行期改 options（清图集 + 重排），不需要换终端；
    // - `initialPrompt` / `onInitialPromptConsumed` / `resumeFrom`：「这次挂载要不要做某件事」
    //   的一次性输入，进依赖会让「消费完清空」直接重跑整个 effect（= 把刚建好的会话重建一次）；
    // - `onSessionCreated`：事件出口，读 ref。
    // 其余 strategy 值经 strategyRef 读取。
  }, [
    cacheKey,
    rebuildCount,
    taskRebuildKey,
    tabAgentId,
    taskCommand,
    taskConfigId,
    attachSessionId,
    scheduleFit,
  ]);

  // 字体同步（触发源 1）：字体是**显示属性**，不是会话身份 —— 改它只动活着的终端，不走
  // 上面的生命周期 effect。**必须声明在主 effect 之后** —— scheduleFit 只是
  // schedulerRef.current?.scheduleFit()，而 schedulerRef 由上面的主 effect 创建。
  // React 按声明顺序执行 effect；若本 effect 在前，cacheKey 变化时主 effect 尚未
  // 跑完（新 scheduler 未建），scheduleFit 会打到 null → 字体变更的 resize 静默丢失。
  //
  // 依赖里的 `rebuildCount`：stall 自愈换了一个新模拟器，它用的是建会话那一刻的字体；
  // 视图可见时没有 cacheKey 变化来带一次同步，所以要在这里补 —— 字体取**当前**值。
  useEffect(() => {
    const entry = strategyRef.current.cache.get(cacheKey);
    if (!entry) return;
    entry.term.options.fontSize = strategyRef.current.fontSize;
    entry.term.options.fontFamily = buildMonoStack(strategyRef.current.fontFamily);
    entry.term.options.lineHeight = resolveTerminalLineHeight(strategyRef.current.fontSize);
    scheduleFit();
  }, [cacheKey, fontSize, fontFamilyProp, scheduleFit, rebuildCount]);

  return (
    <div className="relative flex-1 flex flex-col overflow-hidden min-w-0 min-h-0">
      <TerminalTurnOverlay turnView={turnView} />
      <div
        className="terminal-wrapper xterm-themed-scrollbar flex-1 p-0 pl-2 overflow-hidden min-w-0 min-h-0"
        style={{ backgroundColor: 'var(--terminal-bg)' }}
        ref={wrapperRef}
      />
      <TerminalScrollToBottom isAtBottom={isAtBottom} onClick={handleScrollToBottom} />
    </div>
  );
});
