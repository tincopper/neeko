import { useRef, useState } from 'react';

import { User } from '@/shared/components/icons';

import {
  FilterMenuItem,
  FilterMenuSeparator,
  FilterMenuSurface,
  FilterTriggerButton,
} from './FilterMenuPrimitives';

export interface AuthorFilterMenuProps {
  author: string | null;
  authors: string[];
  currentAuthor: string | null;
  onChange: (author: string | null) => void;
  compact?: boolean;
}

/** Toolbar author filter: All Authors / Me / unique author list. */
export function AuthorFilterMenu({
  author,
  authors,
  currentAuthor,
  onChange,
  compact = false,
}: AuthorFilterMenuProps) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  const label =
    author === null ? 'Author All' : author === currentAuthor ? 'Author Me' : `Author ${author}`;
  const pick = (next: string | null) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <>
      <FilterTriggerButton
        ref={anchorRef}
        label={label}
        title="Filter by author"
        testId="log-filter-author"
        open={open}
        active={author !== null}
        compact={compact}
        icon={<User size={13} />}
        onClick={() => setOpen((v) => !v)}
      />
      <FilterMenuSurface
        anchorRef={anchorRef}
        open={open}
        onClose={() => setOpen(false)}
        closeLabel="Close author filter"
        widthClass="min-w-[200px] max-w-[300px]"
      >
        <div
          className="min-h-0 flex-1 overflow-y-auto py-1"
          role="listbox"
          aria-label="Author filter"
        >
          <FilterMenuItem
            label="All Authors"
            checked={author === null}
            testId="author-filter-all"
            onClick={() => pick(null)}
          />
          <FilterMenuItem
            label="Me"
            checked={Boolean(currentAuthor && author === currentAuthor)}
            disabled={!currentAuthor}
            title={currentAuthor ? currentAuthor : 'No git user configured'}
            testId="author-filter-me"
            onClick={() => {
              if (currentAuthor) pick(currentAuthor);
            }}
          />
          <FilterMenuSeparator />
          {authors.map((name) => (
            <FilterMenuItem
              key={name}
              label={name}
              title={name}
              checked={author === name}
              testId={`author-filter-${name}`}
              onClick={() => pick(name)}
            />
          ))}
        </div>
      </FilterMenuSurface>
    </>
  );
}
