import { describe, expect, it } from 'vitest';

import type { Changelog } from '../../types';
import {
  CHANGELOG_CATEGORY_LABELS,
  CHANGELOG_CATEGORY_ORDER,
  groupChangelog,
  type ChangelogGroup,
} from '../changelogGroups';

const changelog: Changelog = {
  currentVersion: '1.0.10',
  latestVersion: '1.0.13',
  totalVersions: 3,
  source: 'releases',
  releases: [
    {
      version: '1.0.13',
      pubDateUnix: null,
      entries: [
        { category: 'fix', text: 'crash on quit' },
        { category: 'feature', text: 'new updater dialog' },
      ],
    },
    {
      version: '1.0.12',
      pubDateUnix: null,
      entries: [
        { category: 'improvement', text: 'faster git status' },
        { category: 'feature', text: 'changelog grouping' },
      ],
    },
    {
      version: '1.0.11',
      pubDateUnix: null,
      entries: [{ category: 'fix', text: 'window restore' }],
    },
  ],
};

describe('groupChangelog', () => {
  it('returns an empty list for null input', () => {
    expect(groupChangelog(null)).toEqual([]);
  });

  it('groups across versions in fixed category order, newest version first within a group', () => {
    const groups = groupChangelog(changelog);
    expect(groups.map((g) => g.category)).toEqual(['feature', 'improvement', 'fix']);
    expect(groups).toEqual<ChangelogGroup[]>([
      {
        category: 'feature',
        entries: [
          { text: 'new updater dialog', version: '1.0.13' },
          { text: 'changelog grouping', version: '1.0.12' },
        ],
      },
      {
        category: 'improvement',
        entries: [{ text: 'faster git status', version: '1.0.12' }],
      },
      {
        category: 'fix',
        entries: [
          { text: 'crash on quit', version: '1.0.13' },
          { text: 'window restore', version: '1.0.11' },
        ],
      },
    ]);
  });

  it('omits empty categories', () => {
    const onlyFixes: Changelog = {
      ...changelog,
      releases: [
        { version: '1.0.13', pubDateUnix: null, entries: [{ category: 'fix', text: 'x' }] },
      ],
    };
    expect(groupChangelog(onlyFixes)).toEqual([
      { category: 'fix', entries: [{ text: 'x', version: '1.0.13' }] },
    ]);
  });

  it('exposes the canonical category order', () => {
    expect(CHANGELOG_CATEGORY_ORDER).toEqual(['feature', 'improvement', 'fix']);
  });

  it('labels every category', () => {
    expect(CHANGELOG_CATEGORY_ORDER.map((category) => CHANGELOG_CATEGORY_LABELS[category])).toEqual(
      ['Features', 'Improvements', 'Fixes'],
    );
  });
});
