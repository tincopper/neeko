const KB_CLASS =
  'rounded bg-bg-tertiary px-1 py-px font-mono text-[calc(var(--font-size)-3px)] leading-none text-text-secondary';

/** Sticky shortcut hint bar at the bottom of the commit detail pane (English copy). */
export function CommitDetailHintBar() {
  return (
    <div
      data-testid="detail-hint-bar"
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/40 px-3 py-1.5 text-[calc(var(--font-size)-2px)] text-text-muted"
    >
      <span className="inline-flex items-center gap-1">
        <kbd className={KB_CLASS}>Tab</kbd> File list
      </span>
      <span className="text-text-muted">·</span>
      <span className="inline-flex items-center gap-1">
        <kbd className={KB_CLASS}>Double-click</kbd> Open diff
      </span>
      <span className="text-text-muted">·</span>
      <span className="inline-flex items-center gap-1">
        <kbd className={KB_CLASS}>⌘Click</kbd> Multi-select
      </span>
    </div>
  );
}
