import { invoke } from '@tauri-apps/api/core';

import type { Changelog, UpdateStatus } from '../types';

/**
 * 更新域 IPC 包装。
 *
 * 命令名与 `src-tauri/src/lib.rs` 的 `neeko_invoke_handler!` 一一对应；
 * 前端不持有 `updater:*` capability —— 安装路径必须经后端关闭清理。
 */
export const updaterApi = {
  getStatus: (): Promise<UpdateStatus> => invoke<UpdateStatus>('updater_get_status'),
  check: (): Promise<UpdateStatus> => invoke<UpdateStatus>('updater_check'),
  checkBackground: (): Promise<UpdateStatus> => invoke<UpdateStatus>('updater_check_background'),
  download: (): Promise<UpdateStatus> => invoke<UpdateStatus>('updater_download'),
  installAndRestart: (): Promise<void> => invoke<void>('updater_install_and_restart'),
  changelog: (): Promise<Changelog> => invoke<Changelog>('updater_changelog'),
};
