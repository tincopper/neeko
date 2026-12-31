/** open pages 快照的键、版本与容量上限。 */

/** localStorage 键。改动它等于放弃所有旧快照（无迁移链，见 `OPEN_PAGES_SNAPSHOT_VERSION`）。 */
export const OPEN_PAGES_STORAGE_KEY = 'neeko.open-pages.v1';

/** 快照版本。当前只有 1；未知版本一律丢弃（不做猜测式迁移）。 */
export const OPEN_PAGES_SNAPSHOT_VERSION = 1;

/** 单次快照的 tab 上限（防御性：异常状态下别把 localStorage 写爆）。 */
export const OPEN_PAGES_MAX_TABS = 256;

/** 单次快照的序列化字节上限。超限保留旧值并记录错误。 */
export const OPEN_PAGES_MAX_BYTES = 512 * 1024;

/** 单个字符串字段的上限（路径 / 标题 / URL 都受它约束）。 */
export const MAX_FIELD_LENGTH = 4096;

/** 单个数组字段（合并 diff 的文件清单）的上限。 */
export const MAX_LIST_LENGTH = 64;
