import { forwardRef, type ReactNode, type RefObject } from 'react';

import { cn } from '@/lib/utils';
import { AnchoredPopover } from '@/shared/components/AnchoredPopover';
import { Check, ChevronDown, ChevronRight, Search } from '@/shared/components/icons';
import { Input } from '@/ui/Input';

export const FilterTriggerButton = forwardRef<
  HTMLButtonElement,
  {
    label: string;
    title: string;
    testId: string;
    open: boolean;
    active?: boolean;
    compact?: boolean;
    icon?: ReactNode;
    onClick: () => void;
  }
>(function FilterTriggerButton(
  { label, title, testId, open, active = false, compact = false, icon, onClick },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      title={compact ? `${title} · ${label}` : title}
      aria-label={compact ? label : undefined}
      aria-haspopup="listbox"
      aria-expanded={open}
      data-testid={testId}
      className={cn(
        'inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/30 bg-bg-tertiary/40',
        compact ? 'px-1.5' : 'px-2',
        'text-[calc(var(--font-size)-1px)] text-text-secondary transition-colors',
        'hover:bg-bg-hover hover:text-text-primary cursor-pointer',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue',
        active && !open && 'border-accent-blue/30 bg-accent-blue/10 text-accent-blue',
        open && 'border-border bg-bg-hover text-text-primary',
      )}
      onClick={onClick}
    >
      {compact ? (
        <span aria-hidden="true" className="inline-flex shrink-0 items-center">
          {icon}
        </span>
      ) : (
        <>
          <span className="max-w-[150px] truncate">{label}</span>
          <ChevronDown size={11} className="shrink-0 opacity-70" />
        </>
      )}
    </button>
  );
});

export function FilterMenuSurface({
  anchorRef,
  open,
  onClose,
  closeLabel,
  children,
  widthClass = 'min-w-[220px] max-w-[340px]',
}: {
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  closeLabel: string;
  children: ReactNode;
  widthClass?: string;
}) {
  return (
    <AnchoredPopover anchorRef={anchorRef} open={open} onClose={onClose} closeLabel={closeLabel}>
      <div
        className={cn(
          'flex max-h-[min(440px,70vh)] flex-col overflow-hidden rounded-lg border border-border bg-popover',
          'text-[var(--font-size)] text-text-primary shadow-xl',
          widthClass,
        )}
      >
        {children}
      </div>
    </AnchoredPopover>
  );
}

export const FilterMenuSearch = forwardRef<
  HTMLInputElement,
  {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    ariaLabel: string;
    testId: string;
  }
>(function FilterMenuSearch({ value, onChange, placeholder, ariaLabel, testId }, ref) {
  return (
    <div className="shrink-0 border-b border-border p-2">
      <div className="relative">
        <Search
          size={12}
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-text-muted"
        />
        <Input
          ref={ref}
          type="text"
          size="sm"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={ariaLabel}
          data-testid={testId}
          className="pl-6 font-sans text-[var(--font-size)]"
        />
      </div>
    </div>
  );
});

export function FilterMenuItem({
  label,
  checked = false,
  icon,
  meta,
  title,
  disabled = false,
  indent,
  onClick,
  testId,
}: {
  label: string;
  checked?: boolean;
  icon?: ReactNode;
  meta?: ReactNode;
  title?: string;
  disabled?: boolean;
  indent?: number;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={checked}
      disabled={disabled}
      title={title}
      data-testid={testId}
      className={cn(
        'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--font-size)] text-text-primary',
        'hover:bg-bg-hover disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue',
      )}
      style={indent === undefined ? undefined : { paddingLeft: 12 + indent * 14 }}
      onClick={onClick}
    >
      <span className="inline-flex size-4 shrink-0 items-center justify-center text-text-primary">
        {checked ? <Check size={13} /> : icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta ? (
        <span className="ml-auto flex shrink-0 items-center gap-2 text-[calc(var(--font-size)-2px)] text-text-muted">
          {meta}
        </span>
      ) : null}
    </button>
  );
}

export function FilterMenuSeparator() {
  return <div role="separator" className="my-1 h-px shrink-0 bg-border" />;
}

export function FilterMenuGroupHeader({
  label,
  count,
  open,
  onToggle,
  testId,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      data-testid={testId}
      className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[calc(var(--font-size)-1px)] text-text-muted hover:bg-bg-hover hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue"
      onClick={onToggle}
    >
      {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
      <span className="truncate">{label}</span>
      <span className="ml-auto rounded-full bg-bg-tertiary px-1.5 text-[calc(var(--font-size)-3px)] leading-4 tabular-nums text-text-muted">
        {count}
      </span>
    </button>
  );
}

export function FilterMenuScrollHint({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div
      aria-hidden="true"
      className="flex shrink-0 justify-center border-t border-border py-0.5 text-text-muted"
    >
      <ChevronDown size={12} />
    </div>
  );
}
