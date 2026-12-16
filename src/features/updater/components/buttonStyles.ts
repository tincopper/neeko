/** 更新域共享按钮样式（`UpdateCard` 与 `UpdateDialog` 共用，避免复制类串）。 */

export const primaryButton =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-accent-blue text-[var(--text-on-accent)] text-meta font-medium transition-colors hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue disabled:opacity-50 disabled:pointer-events-none';

export const secondaryButton =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-border text-text-primary text-meta transition-colors hover:bg-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue disabled:opacity-50 disabled:pointer-events-none';

export const ghostButton =
  'inline-flex items-center h-7 px-2 rounded-md text-text-secondary text-meta transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue';
