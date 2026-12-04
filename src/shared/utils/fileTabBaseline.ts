import type { FileTabData } from '@/shared/types';

/**
 * 文件 tab 的**已保存基线**（C2 唯一派生点）。
 *
 * 脏判定、关闭确认、保存全部都只问这里，禁止直接比较 `content`：
 * 历史 tab / 未迁移构造点没有 `savedContent`，此时「打开即基线」——
 * 回落成当前快照内容是唯一安全的默认值。
 */
export function savedBaselineOf(data: FileTabData): string {
  return data.savedContent ?? data.content.content;
}
