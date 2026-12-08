import type { AuthMethod, Project, ProjectEnvironment } from '@/shared/types';

/**
 * 连接身份（分组键）的唯一实现。
 *
 * 一个「连接」不是独立实体，只是项目环境的投影：`Wsl` 的身份是发行版，
 * `Remote` 的身份是 `host + port + username`（同 host 不同端口/用户是两个连接，
 * 裸 host 别名匹配会把它们串成一组）。
 *
 * 键的用途只有两类：Map / React 的聚合键、把「哪一组」传给动作。
 * **不得**把它当作持久化身份或从键串反解环境（host 里可以出现 `:`）。
 */
export function remoteConnectionKey(env: { host: string; port: number; username: string }): string {
  return `${env.host}:${env.port}:${env.username}`;
}

/** 环境 → 连接分组键；`Local` 没有连接，返回 `null`。 */
export function connectionKeyOf(environment: ProjectEnvironment): string | null {
  switch (environment.type) {
    case 'Wsl':
      return environment.distro;
    case 'Remote':
      return remoteConnectionKey(environment);
    case 'Local':
      return null;
  }
}

/** 连接身份对应的远程环境（host / port / username / auth 四件套）。 */
export interface RemoteEnvironment {
  host: string;
  port: number;
  username: string;
  auth: AuthMethod;
}

/**
 * 连接身份 → 远程环境（从项目投影里找）。
 *
 * `environment` 是「连接在哪、用什么凭据」的唯一真相；没有任何条目镜像可以依赖。
 * 找不到（该连接已无项目）返回 `null` —— 调用方据此报错，而不是猜一个 host。
 */
export function remoteEnvironmentForConnection(
  projects: readonly Project[],
  connectionKey: string,
): RemoteEnvironment | null {
  for (const project of projects) {
    const env = project.environment;
    if (env.type === 'Remote' && remoteConnectionKey(env) === connectionKey) {
      return { host: env.host, port: env.port, username: env.username, auth: env.auth };
    }
  }
  return null;
}

/** 该连接下的全部项目（删除分组 = 删除它们）。 */
export function projectsOfConnection(
  projects: readonly Project[],
  connectionKey: string,
): Project[] {
  return projects.filter((project) => connectionKeyOf(project.environment) === connectionKey);
}

/**
 * 该连接是否「记住凭据」—— **服务器级策略**，取该连接下任意一个项目的声明。
 *
 * 为什么需要它：「记住凭据」在 UI 上是按服务器勾的，而 `remember_credentials` 存在项目上。
 * 向已有服务器加项目时必须沿用它的既有策略，否则新项目会被当成「不记住」而静默降级为
 * `Unset`（下次重启要重输，且无任何提示）。
 */
export function connectionRemembersCredentials(
  projects: readonly Project[],
  connectionKey: string,
): boolean {
  return projectsOfConnection(projects, connectionKey).some(
    (project) => project.remember_credentials === true,
  );
}
