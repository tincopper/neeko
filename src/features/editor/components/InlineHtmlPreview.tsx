// eslint-disable-next-line no-restricted-imports -- convertFileSrc is needed for converting local file paths to asset URLs
import { convertFileSrc } from '@tauri-apps/api/core';
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useScrollPortSnapshot, type ScrollPort } from '../hooks/useScrollPortSnapshot';

interface InlineHtmlPreviewProps {
  tabKey: string;
  tabId: string;
  content: string;
  basePath?: string;
  fileName: string;
  /** 本 tab 是否活动（隐藏挂载的预览在变可见时补一次挂起的恢复）。 */
  active?: boolean;
}

/**
 * Renders HTML file content inside a sandboxed iframe.
 *
 * - Injects a <base href> tag so relative asset paths resolve correctly via
 *   Tauri's asset protocol.
 * - Injects an anchor-click interceptor so in-page hash links scroll smoothly
 *   instead of triggering iframe navigation.
 * - Restores/saves scrollY across tab switches via the shared `useScrollPortSnapshot`
 *   hook (有布局才写 / load 后恢复).
 *
 * Security note: `allow-scripts allow-same-origin` is intentional — the iframe
 * renders local HTML files authored by the user, so script execution is
 * expected. The combination allows the injected anchor-fix script to run while
 * still sandboxing external network requests.
 */
function InlineHtmlPreview({
  tabKey,
  tabId,
  content,
  basePath,
  fileName,
  active = true,
}: InlineHtmlPreviewProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  /** iframe 已 load（此时才构造滚动端口；load 前 port() 返回 null 让恢复挂起）。 */
  const loadedRef = useRef(false);
  /** load 计数作为 generation：每次（重新）load 都重放一次恢复。 */
  const [loadCount, setLoadCount] = useState(0);

  const htmlContent = useMemo(() => {
    let html = content;

    // Inject <base href> so relative-path resources load correctly (case-insensitive match)
    if (basePath) {
      const dirAssetUrl = convertFileSrc(basePath, 'asset');
      const baseTag = `<base href="${dirAssetUrl}/">`;
      if (/<head\b/i.test(html)) {
        html = html.replace(/<head\b([^>]*)>/i, (m) => `${m}${baseTag}`);
      } else if (/<html\b/i.test(html)) {
        html = html.replace(/<html\b([^>]*)>/i, (m) => `${m}<head>${baseTag}</head>`);
      } else {
        html = `${baseTag}${html}`;
      }
    }

    // Inject anchor-navigation interceptor so hash links scroll in-place (case-insensitive match)
    const anchorFixScript =
      `<script>(function(){` +
      `document.addEventListener('click',function(e){` +
      `var a=e.target.closest?e.target.closest('a[href^="#"]'):null;` +
      `if(!a)return;` +
      `e.preventDefault();e.stopPropagation();` +
      `var h=a.getAttribute('href');` +
      `if(h&&h.length>1){` +
      `var t=document.getElementById(h.slice(1))||document.querySelector(h);` +
      `if(t)t.scrollIntoView({behavior:'smooth',block:'start'});` +
      `}` +
      `},true);` +
      `})();</script>`;

    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${anchorFixScript}</body>`);
    } else if (/<\/html>/i.test(html)) {
      html = html.replace(/<\/html>/i, `${anchorFixScript}</html>`);
    } else {
      html += anchorFixScript;
    }

    return html;
  }, [content, basePath]);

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
    variant: 'html',
    active,
    generation: loadCount,
    port,
  });

  // iframe load 完成后绑定滚动监听（并递增代数触发恢复）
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

  // 卸载时再保存一次（onScroll 可能丢最后一帧），并清理监听。
  // 用 layoutEffect：cleanup 在 React 摘除 DOM ref 之前执行，`port()` 仍能读到 iframe。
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
        // allow-scripts: needed for injected anchor-fix script and user HTML interactivity
        // allow-same-origin: needed for convertFileSrc asset:// URLs to load correctly
        sandbox="allow-scripts allow-same-origin"
        className="w-full h-full border-none"
        title={`Preview: ${fileName}`}
        onLoad={handleLoad}
      />
    </div>
  );
}

export default React.memo(InlineHtmlPreview);
