import React, { useCallback, useEffect, useRef, useState } from 'react';

import {
  getNotificationSettings,
  saveNotificationSettings,
} from '@/features/notification/api/notificationApi';
import { useNotify } from '@/shared/hooks/useNotify';
import type { NotificationSettings } from '@/shared/types/notification';
import { runConfigWrite } from '@/shared/utils/configWriteGate';

import CliHooksSection from './CliHooksSection';

/**
 * 「Agent CLI 状态上报」的设置块（**Settings → Agents**）。
 *
 * # 为什么它住在这里，而不是 Notification 分区
 *
 * 它决定的是「Neeko 能不能读到 agent 的状态 / 标题 / 恢复入口」，与「系统横幅要不要弹」
 * 是两件事。主开关之所以叫 `cliHooks` 并住在 `NotificationSettings` 里，只是因为它最早
 * 的用户是通知；把它继续放在通知菜单里，会让用户去一个错误的地方找一个状态开关
 * （PRD G1）。
 *
 * 数据面仍然读写 `NotificationSettings` —— 那是既有契约（后端 `effective()` 只认
 * 那个字段），本组件只是把**入口**搬到语义正确的位置，不复制一份权限事实。
 *
 * # 为什么每次切换都重新读盘
 *
 * `saveNotificationSettings` 是后端的整份 load-modify-save。若用组件挂载时拿到的快照
 * 当基线，另一个面板（通知分区 / 设置页其它链）期间的改动会被这份旧快照吃掉。
 * 所以写入在**全局门内**先读现值再合并 —— 门是既有的 `runConfigWrite`，不是新机制。
 */
const AgentHooksSettingsSection: React.FC = () => {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [syncToken, setSyncToken] = useState(0);
  const { notify } = useNotify();
  /** 挂载代数：卸载后迟到的读回不许再落 state。 */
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

  const handleMasterChange = useCallback(
    (checked: boolean) => {
      // 先动意图（乐观），失败再回读磁盘现值 —— 与通知分区的口径一致。
      setSettings((previous) =>
        previous === null ? previous : { ...previous, cliHooks: checked },
      );
      void runConfigWrite(async () => {
        const fresh = await getNotificationSettings();
        await saveNotificationSettings({ ...fresh, cliHooks: checked });
        // 文件面同步由 CliHooksSection 负责（它持逐 CLI 覆盖表与状态）。
        setSyncToken((n) => n + 1);
      }).catch(async () => {
        const current = await getNotificationSettings();
        setSettings(current);
        notify('Failed to save agent hook settings', 'error');
      });
    },
    [notify],
  );

  if (settings === null) {
    return <p className="py-3 text-[0.82em] text-text-muted">Loading agent hook settings…</p>;
  }

  return (
    <CliHooksSection
      master={settings.cliHooks}
      onMasterChange={handleMasterChange}
      syncToken={syncToken}
    />
  );
};

export default React.memo(AgentHooksSettingsSection);
