import { Check, Copy, ExternalLink } from 'lucide-react';
import React, { useCallback, useState } from 'react';

import { openInDefaultBrowser } from '@/features/browser/api/browserApi';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';
import { Button } from '@/ui';

/**
 * CLI 安装 / 登录指引。
 *
 * # 为什么 Neeko 不自己跑安装或 `auth login`
 *
 * 两条命令都会弹交互式提示（包管理器选择、浏览器授权）。在 Tauri 里替用户跑，等于把
 * 一个需要人看着的流程塞进后台进程 —— 失败时用户既看不到提示也不知道卡在哪。
 * 所以这里只给**官方链接**与**可复制的命令**，由用户在终端里自己执行。
 *
 * # 为什么安装与登录两条都显示
 *
 * 状态里只能区分「不可用」与「可用」，而不可用的两种原因（没装 / 没登录）修法不同。
 * 让用户两条都看到，比猜一个再让他点「Check again」重来更省事。
 */
export interface CliSetupHintProps {
  /** 展示名，如 `GitHub CLI (gh)`。 */
  cliName: string;
  /** 官方安装页。 */
  installUrl: string;
  /** 官方文档（认证 / 用法）。 */
  docsUrl: string;
  /** 登录命令原文，如 `gh auth login`。 */
  loginCommand: string;
}

export const CliSetupHint = React.memo(function CliSetupHint({
  cliName,
  installUrl,
  docsUrl,
  loginCommand,
}: CliSetupHintProps) {
  const [copied, setCopied] = useState(false);
  // 全仓唯一复制入口：优先 Tauri 插件（免权限提示），回退 navigator.clipboard，
  // 都失败时 toast 报错。本组件直接写 navigator.clipboard 会在 WebView 权限受限时
  // 静默失败 —— 而且没有第二条回退路径。
  const copy = useCopyToClipboard();

  const openLink = useCallback((url: string) => {
    void openInDefaultBrowser(url);
  }, []);

  const handleCopy = useCallback(async () => {
    // 失败**不显示 Copied**：没复制成功还提示成功，比不给按钮更糟。
    const ok = await copy(loginCommand, 'login command');
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }, [copy, loginCommand]);

  return (
    <div className="flex flex-col gap-2">
      <ol className="flex list-inside list-decimal flex-col gap-1.5 text-[0.75em] leading-relaxed text-text-muted">
        <li>
          Install {cliName}:{' '}
          <button
            type="button"
            onClick={() => openLink(installUrl)}
            className="inline-flex items-center gap-1 text-accent-blue hover:underline"
          >
            installation guide
            <ExternalLink aria-hidden="true" className="size-3" />
          </button>
        </li>
        <li>
          Sign in from a terminal:
          <span className="mt-1 flex items-center gap-1.5">
            <code className="rounded border border-border bg-bg-secondary px-1.5 py-0.5 font-mono text-[0.95em] text-text-secondary">
              {loginCommand}
            </code>
            <Button variant="ghost" size="xs" onClick={() => void handleCopy()}>
              {copied ? (
                <>
                  <Check aria-hidden="true" className="size-3 text-accent-green" />
                  Copied
                </>
              ) : (
                <>
                  <Copy aria-hidden="true" className="size-3" />
                  Copy
                </>
              )}
            </Button>
          </span>
        </li>
      </ol>
      <p className="text-[0.72em] leading-relaxed text-text-muted">
        Neeko never runs these commands for you — it only reads the CLI&apos;s state. See the{' '}
        <button
          type="button"
          onClick={() => openLink(docsUrl)}
          className="inline-flex items-center gap-1 text-accent-blue hover:underline"
        >
          docs
          <ExternalLink aria-hidden="true" className="size-3" />
        </button>{' '}
        for details, then press Check again.
      </p>
    </div>
  );
});
