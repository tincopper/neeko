import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useScrollPortSnapshot, type ScrollPort } from '../hooks/useScrollPortSnapshot';

interface SvgPreviewProps {
  tabKey: string;
  tabId: string;
  /** SVG 文本内容（脏编辑实时反映） */
  content: string;
  fileName: string;
  /** 本 tab 是否活动（隐藏挂载的预览在变可见时补一次挂起的恢复）。 */
  active?: boolean;
}

/**
 * SVG 文件预览：iframe srcDoc 渲染，样式与应用隔离。
 *
 * - 透明背景，不覆盖 SVG 自带背景色
 * - 内容编辑实时刷新（srcDoc 由 content 派生）
 * - tab 切换时保存/恢复滚动位置（共享 `useScrollPortSnapshot`：有布局才写 / 加载后恢复）
 * - sandbox 仅授予 allow-same-origin：不执行 SVG 内嵌脚本（P8 安全沙盒）
 */
function SvgPreview({ tabKey, tabId, content, fileName, active = true }: SvgPreviewProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  /** iframe 已 load（此时才构造滚动端口；load 前 port() 返回 null 让恢复挂起）。 */
  const loadedRef = useRef(false);
  /** load 计数作为 generation：每次（重新）load 都重放一次恢复。 */
  const [loadCount, setLoadCount] = useState(0);

  const htmlContent = useMemo(
    () =>
      `<!DOCTYPE html><html><head><style>` +
      `html,body{margin:0;padding:0;background:transparent}` +
      `body{display:flex;justify-content:center;overflow:auto}` +
      `svg{max-width:100%;height:auto;display:block}` +
      `</style></head><body>${content}</body></html>`,
    [content],
  );

  const port = useCallback((): ScrollPort | null => {
    if (!loadedRef.current) return null;
    const iframe = iframeRef.current;
    if (!iframe) return null;
    try {
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument;
      if (!win || !doc) return null;
      return {
        read: () => {
          try {
            return win.scrollY || doc.documentElement.scrollTop || doc.body?.scrollTop || 0;
          } catch {
            return 0;
          }
        },
        viewport: () => {
          try {
            return win.innerHeight || 0;
          } catch {
            return 0;
          }
        },
        content: () => {
          try {
            return doc.documentElement.scrollHeight || 0;
          } catch {
            return 0;
          }
        },
        write: (top) => {
          try {
            win.scrollTo(0, top);
          } catch {
            // sandbox 收紧或跨域时静默失败
          }
        },
      };
    } catch {
      return null;
    }
  }, []);

  const { save } = useScrollPortSnapshot({
    tabKey,
    tabId,
    variant: 'svg',
    active,
    generation: loadCount,
    port,
  });

  // iframe load 完成后挂滚动监听（并递增代数触发恢复）
  const handleLoad = () => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    // 重新 load（content 变化）前摘掉上一次监听，避免重复绑定
    const previousCleanup = (iframe as unknown as { __neekoCleanup?: () => void }).__neekoCleanup;
    if (previousCleanup) previousCleanup();

    try {
      const win = iframe.contentWindow;
      if (win) {
        const onScroll = () => {
          save();
        };
        win.addEventListener('scroll', onScroll, { passive: true });
        (iframe as unknown as { __neekoCleanup?: () => void }).__neekoCleanup = () => {
          try {
            win.removeEventListener('scroll', onScroll);
          } catch {
            // ignore
          }
        };
      }
    } catch {
      // ignore
    }

    loadedRef.current = true;
    setLoadCount((n) => n + 1);
  };

  // 卸载时保存一次滚动位置并清理监听。用 layoutEffect：cleanup 在 React 摘除 DOM ref 之前执行，
  // `port()` 仍能读到 iframe（passive cleanup 时 ref.current 已为 null）。
  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    return () => {
      save();
      const cleanup = (iframe as unknown as { __neekoCleanup?: () => void } | null)?.__neekoCleanup;
      if (cleanup) cleanup();
    };
  }, [save]);

  return (
    <div className="h-full min-h-0 overflow-hidden">
      <iframe
        ref={iframeRef}
        srcDoc={htmlContent}
        // 不授予 allow-scripts：SVG 是已知脚本载体，预览无需脚本；
        // allow-same-origin 供父页面挂滚动监听（editorViewState 恢复）
        sandbox="allow-same-origin"
        className="w-full h-full border-none"
        title={`Preview: ${fileName}`}
        onLoad={handleLoad}
      />
    </div>
  );
}

export default React.memo(SvgPreview);
