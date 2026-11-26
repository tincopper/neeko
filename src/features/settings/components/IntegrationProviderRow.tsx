import { Check, LoaderCircle } from 'lucide-react';
import React, { useCallback, useState } from 'react';

import { cn } from '@/lib/utils';
import type { IntegrationState, ProviderStatus } from '@/shared/types';
import { Button, Input } from '@/ui';

/**
 * Provider 行与其内部零件（状态行 / 徽标映射 / Linear token 表单）。
 *
 * 从 `IntegrationsPanel` 抽出的原因只有一个：面板本体已到 300 行红线，而这块**没有状态**
 * （除了行自身的展开与表单输入）—— 抽走后面板剩下的正好是「状态 + 动作 + 组合」。
 */
export type BadgeTone = 'ok' | 'warn' | 'muted';

const TONE_CLASS: Record<BadgeTone, string> = {
  ok: 'border-accent-green/40 text-accent-green',
  warn: 'border-accent-yellow/40 text-accent-yellow',
  muted: 'border-border text-text-muted',
};

interface ProviderRowProps {
  name: string;
  /** 接入方式（`gh CLI` / `glab CLI` / `Personal API key`）。 */
  transport: string;
  /** 能力摘要。 */
  capabilities: string;
  status: ProviderStatus;
  /** 状态徽标文字。 */
  badge: string;
  tone: BadgeTone;
  /** 详情区（可展开）。 */
  children?: React.ReactNode;
  actions?: React.ReactNode;
}

export const ProviderRow = React.memo(function ProviderRow({
  name,
  transport,
  capabilities,
  status,
  badge,
  tone,
  children,
  actions,
}: ProviderRowProps) {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  const hasDetails = children !== undefined;

  return (
    // 带 `aria-label` 的 `section` 是一个具名 landmark：读屏能按 provider 跳读，
    // 测试也能按名字定位整行（不靠 DOM 结构或按钮索引 —— 加一个 Provider 不该让断言取错行）。
    <section aria-label={name} className="rounded-lg border border-border bg-bg-tertiary">
      <div className="flex flex-wrap items-start gap-3 p-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[0.9em] font-semibold text-text-primary">{name}</h3>
            <span
              className={cn(
                'rounded-full border px-2 py-0.5 text-micro leading-none',
                TONE_CLASS[tone],
              )}
            >
              {badge}
            </span>
          </div>
          <p className="mt-1 text-[0.79em] text-text-muted">
            {transport} · {capabilities}
          </p>
          <StatusLine status={status} />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {actions}
          {hasDetails ? (
            <Button variant="ghost" size="xs" onClick={toggle} aria-expanded={open}>
              {open ? 'Hide' : 'Details'}
            </Button>
          ) : null}
        </div>
      </div>
      {hasDetails && open ? (
        <div className="border-t border-border-subtle px-4 py-3">{children}</div>
      ) : null}
    </section>
  );
});

/** 状态行：checking 有 spinner，blocked 有可见原因（不只靠 title）。 */
function StatusLine({ status }: { status: ProviderStatus }) {
  if (status.status === 'checking') {
    return (
      <p className="mt-1 flex items-center gap-1.5 text-[0.75em] text-text-muted">
        <LoaderCircle aria-hidden="true" className="size-3 animate-spin" />
        {status.reason}
      </p>
    );
  }
  if (status.status === 'ready') {
    return (
      <p className="mt-1 flex items-center gap-1.5 text-[0.75em] text-text-secondary">
        <Check aria-hidden="true" className="size-3 text-accent-green" />
        {status.detail ?? 'Connected'}
      </p>
    );
  }
  return <p className="mt-1 text-[0.75em] leading-relaxed text-text-muted">{status.reason}</p>;
}

/** ProviderStatus → 徽标文案与色调（单一映射点）。 */
export function badgeOf(status: ProviderStatus, readyLabel = 'Connected'): [string, BadgeTone] {
  if (status.status === 'checking') return ['Checking', 'muted'];
  if (status.status === 'ready') return [readyLabel, 'ok'];
  return ['Not available', 'warn'];
}

/** Linear token 表单：只在用户主动编辑时存在，提交后立即清空。 */
export const LinearTokenForm = React.memo(function LinearTokenForm({
  connectLinear,
}: {
  connectLinear: (apiKey: string) => Promise<IntegrationState>;
}) {
  const [apiKey, setApiKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const handleSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (apiKey.trim() === '') return;
      setSubmitting(true);
      setMessage(null);
      try {
        const state = await connectLinear(apiKey);
        // 无论成功失败都清空输入：失败时留在框里的密钥没有第二次用途，只有泄漏风险。
        setApiKey('');
        setMessage(state.kind === 'connected' ? 'Linear API key saved' : state.message);
      } catch (err) {
        setApiKey('');
        setMessage(err instanceof Error ? err.message : 'Could not save the Linear API key');
      } finally {
        setSubmitting(false);
      }
    },
    [apiKey, connectLinear],
  );

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2">
      <label className="text-[0.79em] text-text-secondary" htmlFor="linear-api-key">
        Personal API key
      </label>
      <div className="flex items-center gap-2">
        <Input
          id="linear-api-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder="lin_api_…"
          className="flex-1"
        />
        <Button type="submit" variant="primary" size="sm" disabled={submitting || apiKey === ''}>
          {submitting ? 'Checking…' : 'Save'}
        </Button>
      </div>
      <p className="text-[0.72em] leading-relaxed text-text-muted">
        Stored in your operating system credential store. Neeko never writes it to config files or
        logs.
      </p>
      {message === null ? null : (
        <p role="status" className="text-[0.75em] text-text-secondary">
          {message}
        </p>
      )}
    </form>
  );
});
