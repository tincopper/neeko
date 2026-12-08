import type { GitInfo } from '@/shared/types/git';
import type { ProjectId } from '@/shared/utils/workspaceRef';

export interface WSLProject {
  id: ProjectId;
  name: string;
  path: string;
  distro: string;
  entry_id: string;
  selected_agents: string[];
  selected_ide: string | null;
  git_info?: GitInfo | null;
  avatar_color?: string | null;
}

export interface WSLEntrySession {
  id: string;
  distro: string;
  projects: WSLProject[];
}

export interface RemoteProject {
  id: ProjectId;
  name: string;
  path: string;
  entry_id: string;
  selected_agents: string[];
  selected_ide: string | null;
  git_info?: GitInfo | null;
  avatar_color?: string | null;
}

/**
 * SSH 凭据（与 Rust `AuthMethod` 同形）。
 *
 * **序列化形态**：Rust 侧是外部标记（externally tagged）枚举，unit variant `Unset`
 * 序列化为裸字符串 `"Unset"`，其余变体序列化为 `{ "Password": "…" }` 这样的单键对象。
 * 因此 TS 侧 `Unset` 是字符串字面量而不是 `{ Unset: null }` —— 写成后者会让
 * 「未提供凭据」这条合法状态在反序列化后落进 `default` 分支被当成真实凭据。
 *
 * `Unset` 是**合法状态**（尚未输入 / 重启后未记住），不是错误；消费侧必须先判它。
 */
export type AuthMethod =
  | 'Unset'
  | { Password: string }
  | { KeyFile: string }
  | { KeyFileWithPassphrase: { key_path: string; passphrase: string } };

export interface RemoteEntrySession {
  id: string;
  host: string;
  port: number;
  username: string;
  projects: RemoteProject[];
  saved_auth?: string | null;
}

/**
 * 连接类环境（非 Local）—— 「项目在哪跑」的完整描述，含建连信息。
 *
 * 凭据只住在 `Remote.auth`（一份表示）：不另开 `auth` 参数、不另存一张 auth map。
 */
export type ConnectionEnvironment =
  | { type: 'Wsl'; distro: string }
  | { type: 'Remote'; host: string; port: number; username: string; auth: AuthMethod };

/**
 * 「添加连接项目」的输入。
 *
 * 项目 id **不在**输入里：存在性由后端 `add_connection_project` 建立（唯一真相），
 * 前端只描述「哪个环境 + 哪个路径 + 哪些元数据」。
 */
export interface ConnectionProjectInput {
  environment: ConnectionEnvironment;
  name: string;
  path: string;
  agentId?: string | null;
  ide?: string | null;
  avatarColor?: string | null;
  /**
   * 是否把凭据写进 `sessions.json`（D1：默认不记住）。
   *
   * 它**只**决定落盘时的降级（`false` ⇒ 后端写 `AuthMethod::Unset`），
   * 不改变本次运行期凭据的可用性 —— 凭据本身始终在 `environment.auth`。
   */
  rememberCredentials?: boolean;
}
