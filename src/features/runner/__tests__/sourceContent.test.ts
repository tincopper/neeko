// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_EDITABLE_FILE_BYTES } from '@/shared/utils/fileLimits';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

const readFileContent = vi.hoisted(() => vi.fn());
const dapReadExternalSource = vi.hoisted(() => vi.fn());

vi.mock('@/features/file/api/fileApi', () => ({ readFileContent }));
vi.mock('../api/debugApi', () => ({
  dapReadExternalSource,
  dapSourceContent: vi.fn(),
}));

import { loadStopSourceContent } from '../sourceContent';

const workspace = WorkspaceSession.of('p1', null);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('loadStopSourceContent — 超限契约', () => {
  it('项目内文件超限（后端 EmptyContent）→ failed，不得当真源码打开空白页', async () => {
    readFileContent.mockResolvedValue({
      path: 'src/Big.java',
      content: '',
      size: MAX_EDITABLE_FILE_BYTES + 1,
      is_binary: false,
    });

    const result = await loadStopSourceContent(workspace, 'src/Big.java');

    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') {
      expect(result.error).toBeInstanceOf(Error);
      expect((result.error as Error).message).toContain('too large');
    }
    expect(dapReadExternalSource).not.toHaveBeenCalled();
  });

  it('上限内的项目文件正常返回 project 通道', async () => {
    const content = { path: 'src/A.java', content: 'class A {}', size: 10, is_binary: false };
    readFileContent.mockResolvedValue(content);

    const result = await loadStopSourceContent(workspace, 'src/A.java');

    expect(result).toEqual({ kind: 'project', content });
  });
});
