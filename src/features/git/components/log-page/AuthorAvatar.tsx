import { memo } from 'react';

import { cn } from '@/lib/utils';

const AVATAR_STYLES = [
  'bg-accent-blue/20 text-accent-blue',
  'bg-accent-green/20 text-accent-green',
  'bg-accent-yellow/20 text-accent-yellow',
  'bg-accent-purple/20 text-accent-purple',
  'bg-accent-red/20 text-accent-red',
];

function styleForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return AVATAR_STYLES[Math.abs(hash) % AVATAR_STYLES.length];
}

export interface AuthorAvatarProps {
  name: string;
  size?: 'sm' | 'md';
  className?: string;
}

/** Deterministic colored initial avatar used in commit rows and the detail pane. */
export const AuthorAvatar = memo(function AuthorAvatar({
  name,
  size = 'sm',
  className,
}: AuthorAvatarProps) {
  const trimmed = name.trim();
  const initial = (trimmed[0] ?? '?').toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-medium leading-none',
        size === 'sm'
          ? 'size-4 text-[calc(var(--font-size)-4px)]'
          : 'size-5 text-[calc(var(--font-size)-3px)]',
        styleForName(trimmed),
        className,
      )}
    >
      {initial}
    </span>
  );
});
