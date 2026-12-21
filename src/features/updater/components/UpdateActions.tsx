import React from 'react';

import { openInDefaultBrowser } from '@/features/browser/api/browserApi';
import { Download, RotateCw } from '@/shared/components/icons';
import { Button } from '@/ui/Button';

/**
 * 更新域的动作按钮（无状态，Props 驱动）。
 *
 * 「variant + 图标 + 文案」只写一次：About 页卡片、弹窗、changelog 正文共用同一套入口，
 * 打开外链的 IPC 也只在这里调用（组件不各自裸调 API）。
 */

/** 紧凑按钮的图标尺寸（与 `size="xs"` 按钮配套）。 */
const ICON_CLASS = 'size-3.5';

interface ActionProps {
  onClick: () => void;
  disabled?: boolean;
}

/** 次要样式的 ghost 按钮：比设计系统默认 ghost 低一档对比度。 */
const QUIET_GHOST = 'text-text-secondary hover:text-text-primary';

export const CheckForUpdatesButton: React.FC<ActionProps> = ({ onClick, disabled }) => (
  <Button type="button" variant="secondary" size="xs" onClick={onClick} disabled={disabled}>
    Check for updates
  </Button>
);

export const DownloadInstallButton: React.FC<ActionProps> = ({ onClick, disabled }) => (
  <Button type="button" variant="primary" size="xs" onClick={onClick} disabled={disabled}>
    <Download aria-hidden className={ICON_CLASS} />
    Download and install
  </Button>
);

export const RestartToUpdateButton: React.FC<ActionProps> = ({ onClick, disabled }) => (
  <Button type="button" variant="primary" size="xs" onClick={onClick} disabled={disabled}>
    <RotateCw aria-hidden className={ICON_CLASS} />
    Restart to update
  </Button>
);

export const ViewChangelogButton: React.FC<ActionProps> = ({ onClick, disabled }) => (
  <Button
    type="button"
    variant="ghost"
    size="xs"
    className={QUIET_GHOST}
    onClick={onClick}
    disabled={disabled}
  >
    View changelog
  </Button>
);

export interface RetryButtonProps extends ActionProps {
  variant?: 'primary' | 'ghost';
}

export const RetryButton: React.FC<RetryButtonProps> = ({
  onClick,
  disabled,
  variant = 'primary',
}) => (
  <Button
    type="button"
    variant={variant}
    size="xs"
    className={variant === 'ghost' ? QUIET_GHOST : undefined}
    onClick={onClick}
    disabled={disabled}
  >
    Retry
  </Button>
);

export interface OpenReleasesButtonProps {
  url: string;
  variant?: 'primary' | 'secondary';
}

export const OpenReleasesButton: React.FC<OpenReleasesButtonProps> = ({
  url,
  variant = 'secondary',
}) => (
  <Button
    type="button"
    variant={variant}
    size="xs"
    onClick={() => {
      void openInDefaultBrowser(url);
    }}
  >
    Open releases page
  </Button>
);

export interface SkipVersionToggleProps {
  version: string;
  skipped: boolean;
  onSkip: (version: string) => void;
  onUnskip: () => void;
}

/** 跳过 / 撤销跳过：同一个位置在两种文案间切换（卡片与弹窗共用）。 */
export const SkipVersionToggle: React.FC<SkipVersionToggleProps> = ({
  version,
  skipped,
  onSkip,
  onUnskip,
}) => (
  <Button
    type="button"
    variant="ghost"
    size="xs"
    className={QUIET_GHOST}
    onClick={() => {
      if (skipped) onUnskip();
      else onSkip(version);
    }}
  >
    {skipped ? 'Unskip' : 'Skip this version'}
  </Button>
);
