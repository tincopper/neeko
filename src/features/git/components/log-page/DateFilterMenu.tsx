import { useRef, useState } from 'react';

import { Calendar } from '@/shared/components/icons';

import {
  FilterMenuItem,
  FilterMenuSeparator,
  FilterMenuSurface,
  FilterTriggerButton,
} from './FilterMenuPrimitives';
import { DATE_PRESET_OPTIONS, datePresetTriggerLabel, type DatePreset } from './filterUtils';

export interface DateFilterMenuProps {
  value: DatePreset;
  onChange: (preset: DatePreset) => void;
  compact?: boolean;
}

/** Toolbar date filter: All Dates / Last 24 Hours / 7 Days / 30 Days / Last Year. */
export function DateFilterMenu({ value, onChange, compact = false }: DateFilterMenuProps) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const pick = (next: DatePreset) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <>
      <FilterTriggerButton
        ref={anchorRef}
        label={datePresetTriggerLabel(value)}
        title="Filter by date"
        testId="log-filter-date"
        open={open}
        active={value !== 'all'}
        compact={compact}
        icon={<Calendar size={13} />}
        onClick={() => setOpen((v) => !v)}
      />
      <FilterMenuSurface
        anchorRef={anchorRef}
        open={open}
        onClose={() => setOpen(false)}
        closeLabel="Close date filter"
        widthClass="min-w-[200px] max-w-[280px]"
      >
        <div
          className="min-h-0 flex-1 overflow-y-auto py-1"
          role="listbox"
          aria-label="Date filter"
        >
          <FilterMenuItem
            label="All Dates"
            checked={value === 'all'}
            testId="date-filter-all"
            onClick={() => pick('all')}
          />
          <FilterMenuSeparator />
          {DATE_PRESET_OPTIONS.filter((o) => o.value !== 'all').map((option) => (
            <FilterMenuItem
              key={option.value}
              label={option.label}
              checked={value === option.value}
              testId={`date-filter-${option.value}`}
              onClick={() => pick(option.value)}
            />
          ))}
        </div>
      </FilterMenuSurface>
    </>
  );
}
