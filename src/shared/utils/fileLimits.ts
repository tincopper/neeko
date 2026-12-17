/**
 * 文件可编辑上限（字节）—— 前端与后端 `MAX_EDITABLE_FILE_BYTES` 同源。
 *
 * 红线 4：`read_file_content` 单次 JSON 响应 ≤2MB；超过 512KB 的文件后端只返回
 * 元数据 + 空 content，前端统一走 `oversized` 只读占位（见 `FileEditorFallback`）。
 */
export const MAX_EDITABLE_FILE_BYTES = 512 * 1024;

/**
 * 文件是否超过可编辑上限（后端 `EmptyContent` 响应：content 置空、size 为真实大小）。
 * 这是前端对该事实的唯一派生点——非编辑器消费方（预览/PR/调试源码）
 * 必须经此判定，不得把空 content 当真空文件渲染。
 */
export function isOversizedFile(content: { size: number }): boolean {
  return content.size > MAX_EDITABLE_FILE_BYTES;
}

/** 文件是否在可编辑上限内（二进制与超大文本统一走只读兜底）。 */
export function isEditableFile(content: { is_binary: boolean; size: number }): boolean {
  return !content.is_binary && !isOversizedFile(content);
}
