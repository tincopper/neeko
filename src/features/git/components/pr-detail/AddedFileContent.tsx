import React, { useEffect, useState } from 'react';

import { readFileContent } from '@/features/file/api/fileApi';
import { isOversizedFile } from '@/shared/utils/fileLimits';
import { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

interface AddedFileContentProps {
  projectId: ProjectId;
  filePath: string;
}

/** 新增文件的完整内容视图（主仓投影读取；超限显式提示，不显示成空文件）。 */
const AddedFileContent: React.FC<AddedFileContentProps> = ({ projectId, filePath }) => {
  const [content, setContent] = useState<string | null>(null);
  const [loadingContent, setLoadingContent] = useState(true);
  const [contentError, setContentError] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  useEffect(() => {
    let cancelled = false;
    // PR diff 数据按主仓投影：与它同单元读取，不跟随激活视图（worktree 激活时会读错副本）。
    readFileContent(WorkspaceSession.of(projectId, null), filePath)
      .then((result) => {
        if (!cancelled) {
          // 超限走 EmptyContent（空 content）：显式提示，不得显示成空文件。
          if (isOversizedFile(result)) {
            setTooLarge(true);
          } else {
            setContent(result.content);
          }
          setLoadingContent(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setContentError(String(err));
          setLoadingContent(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, filePath]);
  if (loadingContent) {
    return (
      <div className="flex items-center justify-center py-8 text-[var(--font-size)] text-text-muted">
        Loading file content...
      </div>
    );
  }

  if (tooLarge) {
    return (
      <div className="flex items-center justify-center py-8 text-[var(--font-size)] text-text-muted">
        File too large to display (&gt; 500 KB)
      </div>
    );
  }

  if (contentError || !content) {
    return (
      <div className="flex items-center justify-center py-8 text-[var(--font-size)] text-text-muted">
        {contentError
          ? 'File is not available locally. Check out the PR branch to view content.'
          : 'No content available'}
      </div>
    );
  }

  const lines = content.split('\n');

  return (
    <table className="w-full border-collapse font-mono" style={{ fontSize: 'var(--font-size)' }}>
      <tbody>
        {lines.map((line, i) => (
          <tr key={i} className="bg-diff-added">
            <td className="w-[50px] text-right text-text-muted select-none px-1">{i + 1}</td>
            <td className="w-5 text-center select-none text-accent-green">+</td>
            <td className="whitespace-pre-wrap break-all text-text-primary px-2">{line || ' '}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

export default React.memo(AddedFileContent);
