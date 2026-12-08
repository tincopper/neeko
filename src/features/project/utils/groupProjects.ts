import type { Project } from '@/shared/types';
import { remoteConnectionKey } from '@/shared/utils/connectionIdentity';

/** WSL 分组：按发行版聚合。 */
export interface WslProjectGroup {
  distro: string;
  projects: Project[];
}

/**
 * Remote 分组：按**环境身份**聚合（`host:port:username`）。
 *
 * 分组自带环境身份，SectionHeader / 增删动作只依赖分组键，不再依赖任何 entry 实体 ——
 * 侧栏的输入只有 `projects` 一份。
 */
export interface RemoteProjectGroup {
  /** 分组键 = 环境身份（见 `remoteConnectionKey`）。 */
  key: string;
  host: string;
  port: number;
  username: string;
  projects: Project[];
}

export interface GroupedProjects {
  localProjects: Project[];
  wslGroups: WslProjectGroup[];
  remoteGroups: RemoteProjectGroup[];
}

/**
 * 把项目列表按环境分组的唯一实现（纯函数，单输入 = `projects`）。
 *
 * 从 ProjectsPanel 的 useMemo 主体抽出（组件体积 ratchet / 纯逻辑可测）。
 * 2026-12 起不再接收 `remoteEntries`：连接是环境的派生视图，不是第二份状态 ——
 * 旧实现「未命中 entry 即丢弃」正是远程项目加完不显示的根因。
 */
export function groupProjects(projects: Project[]): GroupedProjects {
  const local: Project[] = [];
  const wslMap = new Map<string, Project[]>();
  const remoteMap = new Map<string, RemoteProjectGroup>();

  for (const project of projects) {
    const env = project.environment;
    if (env.type === 'Wsl') {
      const group = wslMap.get(env.distro) ?? [];
      group.push(project);
      wslMap.set(env.distro, group);
    } else if (env.type === 'Remote') {
      const key = remoteConnectionKey(env);
      const group = remoteMap.get(key) ?? {
        key,
        host: env.host,
        port: env.port,
        username: env.username,
        projects: [],
      };
      group.projects.push(project);
      remoteMap.set(key, group);
    } else {
      local.push(project);
    }
  }

  const wslGroups = Array.from(wslMap.entries()).map(([distro, group]) => ({
    distro,
    projects: group,
  }));

  // 注：原实现还产出 lastGroup / lastProjectId（注释称「DnD 排序落点用」），
  // 但 DnD 实际用的是 over.id（拖放目标的项目 id），与这两个字段无关 ——
  // 它们唯一的消费者是项目之间的那条分割线（2026-10-27 用户定案去掉该线），
  // 故一并删除。删除后不再有「最后一个项目」这个概念。
  return { localProjects: local, wslGroups, remoteGroups: Array.from(remoteMap.values()) };
}
