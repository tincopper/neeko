import { Check, Copy } from 'lucide-react';
import plantumlEncoder from 'plantuml-encoder';
import React, {
  Children,
  useState,
  useEffect,
  useRef,
  useCallback,
  useId,
  useMemo,
  type ReactElement,
  type ReactNode,
} from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';

import { cn } from '@/lib/utils';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';
import { useTransientFlag } from '@/shared/hooks/useTransientFlag';
import { useNotificationStore } from '@/shared/store/notificationStore';
import type { AppTheme } from '@/shared/types';
import { codeLanguageIconSrc } from '@/shared/utils/fileIcons';
import { resolveInternalHref } from '@/shared/utils/markdownLinks';
import { isDarkTheme } from '@/shared/utils/theme';

import { InlineDiffBlock } from './InlineDiffBlock';
import { MarkdownImage } from './MarkdownImage';

// -- Sub-components --

interface MermaidBlockProps {
  code: string;
  theme: AppTheme;
}

function MermaidBlock({ code, theme }: MermaidBlockProps) {
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const uid = useId();
  // React useId 可能产出 ":r0:"（React 18）/"«r0»"（React 19），含 CSS 选择器非法字符；
  // mermaid 内部用 querySelector('#<id>') 定位容器，冒号会导致 "not a valid selector"
  const id = useRef(`mermaid-${uid.replace(/[^a-zA-Z0-9_-]/g, '')}`);
  const cancelledRef = useRef(false);

  // Reset state when inputs change
  useEffect(() => {
    // Defer to avoid sync setState in effect
    Promise.resolve().then(() => {
      setSvg('');
      setError(null);
    });
  }, [code, theme]);

  useEffect(() => {
    cancelledRef.current = false;

    import('mermaid')
      .then(({ default: mermaid }) => {
        if (cancelledRef.current) return;
        const isDark = isDarkTheme(theme);
        mermaid.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default',
        });
        return mermaid.render(id.current, code);
      })
      .then((result) => {
        if (cancelledRef.current || !result) return;
        setSvg(result.svg);
      })
      .catch((err: Error) => {
        if (cancelledRef.current) return;
        setError(err.message || 'Mermaid rendering failed');
      });

    return () => {
      cancelledRef.current = true;
    };
  }, [code, theme]);

  if (error) {
    return (
      <div className="my-4 p-3 rounded border border-accent-red/30 bg-accent-red/10 text-accent-red text-sm">
        Mermaid rendering failed: {error}
      </div>
    );
  }

  if (!svg) {
    return <div className="my-4 animate-pulse bg-bg-tertiary rounded h-32" />;
  }

  return <div className="my-4 flex justify-center" dangerouslySetInnerHTML={{ __html: svg }} />;
}

interface PlantUMLBlockProps {
  code: string;
}

function PlantUMLBlock({ code }: PlantUMLBlockProps) {
  const [hasError, setHasError] = useState(false);

  const url = useMemo(() => {
    try {
      const encoded = plantumlEncoder.encode(code);
      return `https://www.plantuml.com/plantuml/svg/${encoded}`;
    } catch {
      return null;
    }
  }, [code]);

  if (!url) {
    return (
      <div className="my-4 p-3 rounded border border-accent-red/30 bg-accent-red/10 text-accent-red text-sm">
        PlantUML encoding failed
      </div>
    );
  }

  if (hasError) {
    return (
      <div className="my-4 p-3 rounded border border-accent-yellow/30 bg-accent-yellow/10 text-accent-yellow text-sm">
        PlantUML diagram failed to load
      </div>
    );
  }

  return (
    <div className="my-4 flex justify-center">
      <img
        src={url}
        alt="PlantUML diagram"
        className="max-w-full rounded"
        onError={() => setHasError(true)}
      />
    </div>
  );
}

// -- Main component --

interface MarkdownPreviewProps {
  content: string;
  theme: AppTheme;
  className?: string;
  basePath?: string;
  /** 点击内部相对链接时的回调（resolve 为绝对路径后调用）；不传则走 toast 兜底提示 */
  onInternalLinkClick?: (absPath: string) => void;
}

function extractCodeText(children: React.ReactNode): string {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (!children) return '';
  if (Array.isArray(children)) {
    return children.map(extractCodeText).join('');
  }
  // React element (rehype-highlight wraps text in span.hljs-* elements)
  if (typeof children === 'object' && 'props' in children) {
    return extractCodeText(children.props.children);
  }
  return '';
}

interface FencedCodeBlockProps {
  lang: string;
  code: string;
  codeClassName?: string;
  children: React.ReactNode;
}

function FencedCodeBlock({ lang, code, codeClassName, children }: FencedCodeBlockProps) {
  const copyToClipboard = useCopyToClipboard();
  const { flag: copied, flash } = useTransientFlag(1500);

  const handleCopy = useCallback(async () => {
    const ok = await copyToClipboard(code, 'code block');
    if (ok) {
      flash();
    }
  }, [code, copyToClipboard, flash]);

  // 版式契约：**只有一个外框**。语言标签与复制按钮共处 header 行（header 与代码区是兄弟），
  // 代码区不再自带边框/底色 —— 否则语言标签在框外、代码区在框内，视觉上是两层框。
  return (
    <div className="md-code-block group my-4 rounded-md border border-border bg-bg-secondary overflow-hidden">
      <div className="md-code-head flex items-center justify-between gap-2 h-7 px-2.5 border-b border-border bg-bg-tertiary">
        <span className="md-code-lang flex items-center gap-1.5 min-w-0 text-[11px] leading-none text-text-muted font-mono">
          <img
            src={codeLanguageIconSrc(lang)}
            alt=""
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0"
          />
          <span className="truncate">{lang}</span>
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? 'Copied' : 'Copy code'}
          title={copied ? 'Copied' : 'Copy code'}
          className={cn(
            'shrink-0 w-5 h-5 inline-flex items-center justify-center rounded',
            'opacity-60 group-hover:opacity-100 focus:opacity-100 transition-opacity',
            'text-text-muted hover:text-text-primary hover:bg-bg-hover',
            copied && 'text-accent-green opacity-100',
          )}
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
        </button>
      </div>
      <pre>
        <code className={codeClassName}>{children}</code>
      </pre>
    </div>
  );
}

function MarkdownPreviewImpl({
  content,
  theme,
  className,
  basePath,
  onInternalLinkClick,
}: MarkdownPreviewProps) {
  return (
    <div className={`markdown-preview${className ? ` ${className}` : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeHighlight]}
        components={{
          // 围栏代码块统一由 `pre` 承接：react-markdown 恒产出 `pre > code`，
          // 若在 `code` 里换成带外框的组件，就会得到 `pre > div(框) > pre > code` ——
          // 外层 `pre` 的边框/底色与内层框叠成两层（用户截图反馈的「外部多一个框」）。
          // 因此 `code` 只负责行内代码，`pre` 负责围栏块（与 agent-chat/MessageContent 同分工）。
          pre({ children }) {
            const first = Children.toArray(children)[0];
            if (!first || typeof first !== 'object' || !('props' in first)) {
              return <pre>{children}</pre>;
            }
            const child = first as ReactElement<{ children?: ReactNode; className?: string }>;
            const codeClassName = child.props?.className;
            const lang = /language-(\w+)/.exec(String(codeClassName ?? ''))?.[1];
            const codeString = extractCodeText(child.props?.children).replace(/\n$/, '');

            if (lang === 'mermaid') {
              return <MermaidBlock code={codeString} theme={theme} />;
            }

            if (lang === 'plantuml') {
              return <PlantUMLBlock code={codeString} />;
            }

            if (lang === 'diff') {
              return <InlineDiffBlock code={codeString} />;
            }

            if ((lang === 'svg' || lang === 'html') && codeString.includes('<svg')) {
              return (
                <div
                  className="my-4 flex justify-center"
                  dangerouslySetInnerHTML={{ __html: codeString }}
                />
              );
            }

            if (!lang) {
              return (
                <FencedCodeBlock lang="text" code={codeString} codeClassName={codeClassName}>
                  {child.props?.children}
                </FencedCodeBlock>
              );
            }

            return (
              <FencedCodeBlock lang={lang} code={codeString} codeClassName={codeClassName}>
                {child.props?.children}
              </FencedCodeBlock>
            );
          },
          code({ className: codeClassName, children }) {
            // 行内代码：围栏块已由 `pre` 接管，这里只落裸 `<code>`（选择器见
            // markdown.css 的 `code:not(pre code)`，护栏 styles/__tests__/themeTokens.test.ts）。
            // 刻意**不**透传其余 props：react-markdown 会把 mdast `node` 放进 props，
            // 展开到 DOM 会得到 `node="[object Object]"` 这个属性。
            return <code className={codeClassName}>{children}</code>;
          },
          img({ src, alt }) {
            return <MarkdownImage src={src} alt={alt} basePath={basePath} />;
          },
          a({ href, children, ...props }) {
            // 保持浏览器默认行为的链接：外链（http/https/协议相对）、邮件/电话协议、同页锚点。
            // 其余（内部相对路径）一律 preventDefault 阻断 webview 页面导航（闪退根因）。
            const isDefaultLink =
              !!href &&
              (/^(https?:)?\/\//.test(href) ||
                /^(mailto|tel):/i.test(href) ||
                href.startsWith('#'));
            const isExternal = href && /^(https?:)?\/\//.test(href);
            const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
              if (isDefaultLink) return;
              e.preventDefault();
              const abs = href ? resolveInternalHref(href, basePath) : '';
              if (abs && onInternalLinkClick) {
                onInternalLinkClick(abs);
                return;
              }
              useNotificationStore
                .getState()
                .addNotification({ type: 'error', title: 'Cannot Open Link', message: href ?? '' });
            };
            return (
              <a
                href={href}
                target={isExternal ? '_blank' : undefined}
                rel={isExternal ? 'noopener noreferrer' : undefined}
                {...props}
                onClick={handleLinkClick}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export const MarkdownPreview = React.memo(MarkdownPreviewImpl);
