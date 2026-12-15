import { useRef, useState } from 'react';

import { Folder } from '@/shared/components/icons';

import {
  FilterMenuItem,
  FilterMenuScrollHint,
  FilterMenuSeparator,
  FilterMenuSurface,
  FilterTriggerButton,
} from './FilterMenuPrimitives';

export interface PathFilterMenuProps {
  path: string | null;
  paths: string[];
  onChange: (path: string | null) => void;
  compact?: boolean;
}

/** Toolbar path filter: All Paths / repository top-level directories. */
export function PathFilterMenu({ path, paths, onChange, compact = false }: PathFilterMenuProps) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const pick = (next: string | null) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <>
      <FilterTriggerButton
        ref={anchorRef}
        label={path ? `Path ${path}` : 'Path All'}
        title="Filter by path"
        testId="log-filter-path"
        open={open}
        active={path !== null}
        compact={compact}
        icon={<Folder size={13} />}
        onClick={() => setOpen((v) => !v)}
      />
      <FilterMenuSurface
        anchorRef={anchorRef}
        open={open}
        onClose={() => setOpen(false)}
        closeLabel="Close path filter"
        widthClass="min-w-[220px] max-w-[300px]"
      >
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className="min-h-0 flex-1 overflow-y-auto py-1"
            role="listbox"
            aria-label="Path filter"
          >
            <FilterMenuItem
              label="All Paths"
              checked={path === null}
              testId="path-filter-all"
              onClick={() => pick(null)}
            />
            {paths.length > 0 ? <FilterMenuSeparator /> : null}
            {paths.map((entry) => (
              <FilterMenuItem
                key={entry}
                label={entry}
                title={entry}
                checked={path === entry}
                testId={`path-filter-${entry}`}
                onClick={() => pick(entry)}
              />
            ))}
          </div>
          <FilterMenuScrollHint visible={paths.length > 8} />
        </div>
      </FilterMenuSurface>
    </>
  );
}
