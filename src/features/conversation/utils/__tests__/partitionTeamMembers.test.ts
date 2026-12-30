// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { ConversationMeta } from '../../types';
import {
  groupConversationsByDate,
  partitionTeamMembers,
  TEAM_MEMBERS_GROUP_KEY,
  TEAM_MEMBERS_GROUP_LABEL,
} from '../groupByDate';

const NOW = new Date('2026-11-24T12:00:00Z').getTime();

function meta(id: string, overrides: Partial<ConversationMeta> = {}): ConversationMeta {
  return {
    id,
    nativeSessionId: `n-${id}`,
    agentId: 'claude-code',
    title: id,
    startedAt: NOW,
    updatedAt: NOW,
    messageCount: 1,
    preview: '',
    filePath: `/tmp/${id}.jsonl`,
    projectPath: null,
    userTitle: null,
    tags: [],
    ...overrides,
  };
}

describe('partitionTeamMembers', () => {
  it('把团队成员会话拆出去，两侧都保持原顺序', () => {
    const a = meta('a');
    const b = meta('b', { teamMember: true });
    const c = meta('c');
    const d = meta('d', { teamMember: true });

    const { mine, team } = partitionTeamMembers([a, b, c, d]);

    expect(mine).toEqual([a, c]);
    expect(team).toEqual([b, d]);
  });

  it('空集合 ⇒ 普通清单逐项相同（没有团队的机器上零行为变化）', () => {
    const list = [meta('a'), meta('b')];
    const { mine, team } = partitionTeamMembers(list);
    expect(team).toEqual([]);
    expect(mine).toEqual(list);
  });

  it('缺失 teamMember（旧载荷）按普通会话读', () => {
    const legacy = meta('legacy');
    expect(partitionTeamMembers([legacy]).mine).toEqual([legacy]);
  });
});

describe('团队成员分组与按日期分组并存', () => {
  it('拆分后追加的「Team members」分组不参与日期分桶', () => {
    const mine = meta('mine');
    const member = meta('member', { teamMember: true });

    const { mine: myList, team } = partitionTeamMembers([mine, member]);
    const groups = groupConversationsByDate(myList);

    expect(groups.some((group) => group.items.includes(member))).toBe(false);
    expect(team).toEqual([member]);
    expect(TEAM_MEMBERS_GROUP_KEY).toBe('teamMembers');
    expect(TEAM_MEMBERS_GROUP_LABEL).toBe('Team members');
  });
});
