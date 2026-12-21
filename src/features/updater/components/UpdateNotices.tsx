import React from 'react';

/** 更新域的就地提示文案（卡片与弹窗共用）。 */

/** 命令被拒绝的原因：就地提示，不覆盖后端权威状态（红线 17）。 */
export const ActionErrorText: React.FC<{ message: string }> = ({ message }) => (
  <span className="text-meta text-accent-red break-words">{message}</span>
);

/** 包管理器安装的版本无法原地升级：引导用户去发布页。 */
export const ManualInstallNote: React.FC = () => (
  <span className="text-meta text-text-muted">
    Installed via a package manager — download the new version from the releases page.
  </span>
);
