import React from 'react';

/**
 * 工具条内的竖分隔条（胶囊与面板共用）。
 *
 * 纯展示、无状态：此前 `w-px h-4 bg-border mx-1` 的字面量散在 5 处 JSX 里，
 * 改间距 / 颜色必然漏改 —— 收敛到这一处。
 */
const ToolbarDivider: React.FC = () => <span className="w-px h-4 bg-border mx-1" />;

export default ToolbarDivider;
