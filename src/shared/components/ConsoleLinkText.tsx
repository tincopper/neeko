/**
 * DOM 文本链接渲染适配器：把一行文本里可解析且校验成功的路径渲染为可点击片段。
 *
 * 交互统一为 `Cmd/Ctrl + 点击` 跳转（普通点击不拦截，保留文本选择/复制）；
 * 解析复用 `parseConsoleLinks`，校验/打开经 `ConsoleLinkSession`（由面板注入）。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { parseConsoleLinks } from '@/shared/utils/console-links/parse';
import type { ConsoleLinkSession, ResolvedConsoleLink } from '@/shared/utils/console-links/types';

interface ConsoleLinkTextProps {
  text: string;
  session: ConsoleLinkSession | null;
}

const EMPTY_RESOLVED: ReadonlyMap<number, ResolvedConsoleLink> = new Map();

interface ResolvedState {
  /** 解析结果所属的文本：渲染期 key 不匹配时按空处理（不依赖 effect 同步清空）。 */
  text: string;
  map: ReadonlyMap<number, ResolvedConsoleLink>;
}

const ConsoleLinkText: React.FC<ConsoleLinkTextProps> = ({ text, session }) => {
  const spans = useMemo(() => parseConsoleLinks(text), [text]);
  const [resolvedState, setResolvedState] = useState<ResolvedState>({
    text: '',
    map: EMPTY_RESOLVED,
  });
  const resolvedBySpan =
    session && resolvedState.text === text ? resolvedState.map : EMPTY_RESOLVED;

  useEffect(() => {
    if (!session || spans.length === 0) return;
    let cancelled = false;
    void Promise.all(
      spans.map((span) =>
        session.resolve(span).catch((error) => {
          console.error('[console-links] resolve failed:', error);
          return null;
        }),
      ),
    ).then((results) => {
      if (cancelled) return;
      const next = new Map<number, ResolvedConsoleLink>();
      results.forEach((result, index) => {
        if (result) next.set(index, result);
      });
      setResolvedState({ text, map: next });
    });
    return () => {
      cancelled = true;
    };
  }, [spans, session, text]);

  const activate = useCallback(
    (link: ResolvedConsoleLink) => {
      if (!session) return;
      void session.activate(link).catch((error) => {
        console.error('[console-links] failed to open link:', error);
      });
    },
    [session],
  );

  if (!session || spans.length === 0 || resolvedBySpan.size === 0) {
    return <>{text}</>;
  }

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  spans.forEach((span, index) => {
    if (span.start > cursor) parts.push(text.slice(cursor, span.start));
    const link = resolvedBySpan.get(index);
    if (link) {
      parts.push(
        <span
          key={`link-${span.start}`}
          role="link"
          tabIndex={0}
          className="cursor-pointer underline decoration-dotted underline-offset-2 hover:decoration-solid"
          title="Cmd/Ctrl+Click to open"
          onClick={(event) => {
            if (!(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            event.stopPropagation();
            activate(link);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              activate(link);
            }
          }}
        >
          {span.text}
        </span>,
      );
    } else {
      parts.push(span.text);
    }
    cursor = span.end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
};

export default React.memo(ConsoleLinkText);
