import React, { useCallback, useEffect, useRef, useState } from 'react';

import {
  getNotificationSettings,
  saveNotificationSettings,
} from '@/features/notification/api/notificationApi';
import { useNotify } from '@/shared/hooks/useNotify';
import type { NotificationSettings } from '@/shared/types/notification';
import { runConfigWrite } from '@/shared/utils/configWriteGate';

/**
 * 「Agent CLI hooks 还关着」的**一次性**提示条（工作项执行区）。
 *
 * # 为什么是提示条，不是启动即弹的模态
 *
 * 模态在用户没表达「我要这个」的时候打断他；而这条提示只有在他正看着执行记录、正需要
 * 状态 / transcript 的时候才有意义。放在这里，它的因果是自明的：**你正在看结果，而
 * Neeko 读不到会话**。
 *
 * # 为什么需要 `cliHooksPrompted`
 *
 * 只有一个 `cliHooks` 布尔时，「用户拒绝过」和「从没问过」是同一种状态：
 * 要么每次进来都再问一遍（骚扰），要么干脆不问（能力永远不可发现）。两个布尔才能表达
 * 「问过一次、答案是不要」。
 *
 * # 「同意」要同时做两件事
 *
 * 记下意图（`cliHooks: true`）**并**记下已问过；文件面的安装由设置页那条既有链路负责
 * （`CliHooksSection` 收到主开关变更后同步）。本组件不碰用户配置文件。
 */
const AgentHooksHint: React.FC = () => {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const { notify } = useNotify();
  const generation = useRef(0);

  useEffect(() => {
    const mine = ++generation.current;
    void getNotificationSettings().then((next) => {
      // 读回来的不是一个完整设置对象（命令缺失 / 老后端 / 测试替身）⇒ 当未就绪：
      // 本组件的每一句话都在描述「开关当前是什么」，而没有开关时说什么都是猜。
      if (mine !== generation.current) return;
      setSettings(typeof next?.cliHooks === 'boolean' ? next : null);
    });
    return () => {
      generation.current += 1;
    };
  }, []);

  /**
   * 记下答案（两个布尔一起写），随后收起提示条。
   *
   * 失败时**不收起**：假装记住会让用户以为「已经答应过」，而实际上下次还会问 —— 那时
   * 他更困惑。错误当场说出来，提示条留着可以重试。
   */
  const answer = useCallback(
    (enable: boolean) => {
      setSaving(true);
      void runConfigWrite(async () => {
        const fresh = await getNotificationSettings();
        await saveNotificationSettings({
          ...fresh,
          cliHooks: enable ? true : fresh.cliHooks,
          cliHooksPrompted: true,
        });
        setSettings({ ...fresh, cliHooks: enable ? true : fresh.cliHooks, cliHooksPrompted: true });
        setSaving(false);
      }).catch(() => {
        setSaving(false);
        notify('Could not save the agent hook preference', 'error');
      });
    },
    [notify],
  );

  // 没读过设置 / 已经开着 / 已经问过 ⇒ 什么都不渲染（提示条不该常驻）。
  if (settings === null || settings.cliHooks || settings.cliHooksPrompted) return null;

  return (
    <div
      role="status"
      data-testid="agent-hooks-hint"
      className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-bg-tertiary px-2 py-1.5"
    >
      <p className="min-w-0 flex-1 text-micro text-text-secondary">
        Agent CLI hooks are off — Neeko cannot read live status, titles or resume for these
        sessions.
      </p>
      <button
        type="button"
        disabled={saving}
        onClick={() => answer(true)}
        className="shrink-0 rounded px-1.5 py-0.5 text-micro font-semibold text-accent-blue hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none"
      >
        Enable
      </button>
      <button
        type="button"
        disabled={saving}
        onClick={() => answer(false)}
        className="shrink-0 rounded px-1.5 py-0.5 text-micro text-text-muted hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none"
      >
        Not now
      </button>
    </div>
  );
};

export default React.memo(AgentHooksHint);
