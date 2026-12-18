/**
 * 无源码 jar 行尾的「下载源码」图标按钮（IDEA 的 Download Sources）。
 *
 * 为什么是图标而不是一行文字：文字行占宽度、抢注意力，且它描述的是**动作**而非内容。
 * 图标挂在 `xxx.jar` 行尾 —— 不展开、不新增行；hover 给出 `Download xxx-sources.jar`。
 *
 * 从 `FileTreeRow` 抽出以守 300 行 ratchet（渲染职责单一：一个按钮 + 两种态）。
 */
import type React from 'react';

import { Download } from '@/shared/components/icons';

interface ExternalDownloadButtonProps {
  /** hover 提示（`Download xxx-sources.jar`；文件名由后端给，不在前端拼）。 */
  hint?: string;
  downloading: boolean;
  onDownload: () => void;
}

export default function ExternalDownloadButton({
  hint,
  downloading,
  onDownload,
}: ExternalDownloadButtonProps) {
  const label = hint ?? 'Download sources';
  return (
    <button
      type="button"
      className="shrink-0 w-4 h-4 flex items-center justify-center rounded text-text-muted hover:text-accent-blue hover:bg-bg-hover transition-colors"
      title={label}
      aria-label={label}
      disabled={downloading}
      onPointerDown={(e: React.PointerEvent) => e.stopPropagation()}
      onClick={(e: React.MouseEvent) => {
        // 阻止冒泡：否则会触发行的选中 / 展开逻辑
        e.stopPropagation();
        if (!downloading) onDownload();
      }}
    >
      {downloading ? (
        // 转圈比图标略大、用强调色：下载可能持续数秒（几十 MB），12px 的细环在行内
        // 几乎看不见 —— 这正是「点了没反馈」的观感来源。
        <span
          className="w-3.5 h-3.5 rounded-full border-2 border-accent-blue border-t-transparent animate-spin"
          role="status"
          aria-label="Downloading sources"
        />
      ) : (
        <Download size={12} />
      )}
    </button>
  );
}
