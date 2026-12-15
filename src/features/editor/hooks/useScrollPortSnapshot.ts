import { useCallback, useLayoutEffect, useRef } from 'react';

import {
  getViewSnapshot,
  hasLayoutBox,
  setViewSnapshot,
  targetScrollTop,
  type ViewVariant,
} from '@/shared/utils/editorViewState';

/**
 * 预览容器的滚动端口抽象：
 * - div 容器（markdown / json）：读自身 scrollTop / clientHeight / scrollHeight；
 * - iframe 容器（svg / html）：读 contentWindow / documentElement。
 * 差异（含 sandbox / 跨域 try/catch）留在组件的 `port()` 构造里，hook 只消费这四个方法。
 */
export interface ScrollPort {
  /** 当前滚动位置（div.scrollTop / iframe win.scrollY）。 */
  read(): number;
  /** 视口高（div.clientHeight / iframe win.innerHeight）。 */
  viewport(): number;
  /** 内容高（div.scrollHeight / iframe docElement.scrollHeight）。 */
  content(): number;
  write(top: number): void;
}

interface UseScrollPortSnapshotParams {
  tabKey: string;
  tabId: string;
  variant: ViewVariant;
  /** 可见性：变为 true 时补一次挂起的恢复（隐藏挂载时测不了布局）。 */
  active: boolean;
  /** 内容 / 重新加载的代数（markdown 的 content、iframe 的 load 计数）。变化即重放恢复。 */
  generation: unknown;
  /** 取当前滚动端口；组件未就绪（iframe 未 load）返回 null。 */
  port: () => ScrollPort | null;
}

/**
 * 预览滚动快照的共享 hook（任务 12-15 Step 3，同族容器 R5）：
 * 与 `useEditorViewSnapshot` 同一对判据 —— I1 有布局盒才写、I2 恢复完成前不写、
 * I3 未测量挂起（不 clamp 成 0）。
 *
 * 触发是事件（挂载 / generation 变化 / active 变为 true），不做循环 rAF 重试
 * （隐藏 tab 的 rAF 循环每帧一次强制布局读，不占帧预算）。
 */
export function useScrollPortSnapshot({
  tabKey,
  tabId,
  variant,
  active,
  generation,
  port,
}: UseScrollPortSnapshotParams): { save(): void } {
  /**
   * 恢复状态机：
   * - `pending`：尚未恢复完成（含未测量 / 端口未就绪挂起）；此时不得写快照（I2）；
   * - `done`：已恢复（或无需恢复），写入按 I1 布局盒判据放行。
   */
  const restoreRef = useRef<'pending' | 'done'>('pending');
  const portRef = useRef(port);

  // ref 镜像在同一 effect 中同步（每次渲染都刷新），且在恢复 effect 之前执行。
  useLayoutEffect(() => {
    portRef.current = port;
  });

  const tryRestore = useCallback(() => {
    if (restoreRef.current === 'done') return;
    const p = portRef.current();
    if (!p) return; // 端口未就绪（iframe 未 load）：留在 pending，等 generation 变化
    try {
      const snap = getViewSnapshot(tabKey, tabId, variant);
      if (!snap) {
        restoreRef.current = 'done';
        return;
      }
      const target = targetScrollTop(snap.scrollTop, p.viewport(), p.content());
      if (target === null) return; // 仍无布局盒 ⇒ 留在 pending，等下一次触发
      p.write(target);
      restoreRef.current = 'done';
    } catch {
      // sandbox 收紧 / 跨域等读取失败：留在 pending，不写快照
    }
  }, [tabKey, tabId, variant]);

  const save = useCallback(() => {
    if (restoreRef.current !== 'done') return; // I2：初值不是用户状态
    const p = portRef.current();
    if (!p) return;
    try {
      if (!hasLayoutBox(p.viewport(), p.content())) return; // I1：0 不是滚动位置
      setViewSnapshot(tabKey, tabId, variant, { scrollTop: p.read() });
    } catch {
      // 读取失败不落盘
    }
  }, [tabKey, tabId, variant]);

  // 身份 / 内容代数变化：重置恢复状态并重放（markdown content 变化、iframe 重新 load）。
  useLayoutEffect(() => {
    restoreRef.current = 'pending';
    tryRestore();
  }, [tabKey, tabId, variant, generation, tryRestore]);

  // 变为可见：补一次挂起的恢复（不重置已完成状态；能否恢复只由布局盒判据决定）。
  useLayoutEffect(() => {
    if (!active) return;
    tryRestore();
  }, [active, tryRestore]);

  return { save };
}
