// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { AuthMethod } from '@/shared/types/connection';
import { remoteConnectionKey } from '@/shared/utils/connectionIdentity';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

import { groupProjects } from '../groupProjects';

const wsl = (id: string, distro: string) =>
  createProject({ id: id as ProjectId, name: id, environment: { type: 'Wsl', distro } });

const remote = (
  id: string,
  host: string,
  port = 22,
  username = 'dev',
  auth: AuthMethod = { Password: 'x' },
) =>
  createProject({
    id: id as ProjectId,
    name: id,
    environment: { type: 'Remote', host, port, username, auth },
  });

describe('groupProjects', () => {
  it('空列表：三个区段都为空', () => {
    expect(groupProjects([])).toEqual({ localProjects: [], wslGroups: [], remoteGroups: [] });
  });

  it('全部 Local：保持顺序', () => {
    const local1 = createProject({ id: 'p1' as ProjectId, name: 'one' });
    const local2 = createProject({ id: 'p2' as ProjectId, name: 'two' });

    const result = groupProjects([local1, local2]);

    expect(result.localProjects.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(result.wslGroups).toEqual([]);
    expect(result.remoteGroups).toEqual([]);
  });

  it('WSL 按 distro 聚合', () => {
    const result = groupProjects([wsl('a', 'Ubuntu'), wsl('b', 'Ubuntu'), wsl('c', 'Debian')]);

    expect(result.wslGroups.map((g) => [g.distro, g.projects.length])).toEqual([
      ['Ubuntu', 2],
      ['Debian', 1],
    ]);
    expect(result.localProjects).toEqual([]);
  });

  it('Remote 仅凭 projects[].environment 就能分组（不需要任何连接条目）', () => {
    const result = groupProjects([remote('r1', 'build.example.com'), remote('r2', 'other.host')]);

    expect(result.remoteGroups.map((g) => [g.key, g.projects.map((p) => p.id)])).toEqual([
      [remoteConnectionKey({ host: 'build.example.com', port: 22, username: 'dev' }), ['r1']],
      [remoteConnectionKey({ host: 'other.host', port: 22, username: 'dev' }), ['r2']],
    ]);
    // 分组自带环境身份（供 SectionHeader / 增删动作使用），不再退化为 host 别名匹配
    expect(result.remoteGroups[0]).toMatchObject({
      host: 'build.example.com',
      port: 22,
      username: 'dev',
    });
  });

  it('同 host、不同 port 或 username → 两个独立分组（不串组）', () => {
    const result = groupProjects([
      remote('r1', 'build.example.com', 22, 'dev'),
      remote('r2', 'build.example.com', 2222, 'dev'),
      remote('r3', 'build.example.com', 22, 'root'),
    ]);

    expect(result.remoteGroups).toHaveLength(3);
    expect(result.remoteGroups.map((g) => g.projects.map((p) => p.id))).toEqual([
      ['r1'],
      ['r2'],
      ['r3'],
    ]);
  });

  it('混合区段：三个区段各自独立聚合，互不吞并', () => {
    const local = createProject({ id: 'l1' as ProjectId, name: 'local' });
    const wslProject = wsl('w1', 'Ubuntu');
    const remoteProject = remote('r1', 'build.example.com');

    const result = groupProjects([local, wslProject, remoteProject]);

    expect(result.localProjects.map((p) => p.id)).toEqual(['l1']);
    expect(result.wslGroups.map((g) => g.distro)).toEqual(['Ubuntu']);
    expect(result.remoteGroups).toHaveLength(1);
  });
});
