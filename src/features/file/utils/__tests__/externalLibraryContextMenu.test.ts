// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import {
  archiveDisplayPath,
  buildExternalContextMenuItems,
  type ExternalContextMenuContext,
} from '../externalLibraryContextMenu';
import type { ExternalNodeMeta } from '../externalLibraryTree';

function ctx(overrides: Partial<ExternalContextMenuContext> = {}): ExternalContextMenuContext {
  return {
    isLocal: true,
    copyToClipboard: vi.fn().mockResolvedValue(true),
    revealInFileManager: vi.fn(),
    openFile: vi.fn(),
    reload: vi.fn(),
    rescan: vi.fn(),
    rescanAll: vi.fn(),
    ...overrides,
  };
}

function meta(overrides: Partial<ExternalNodeMeta> = {}): ExternalNodeMeta {
  return {
    languageId: 'go',
    rootPath: '/usr/local/go/src',
    id: '/usr/local/go/src',
    origin: { kind: 'sdkStdlib', label: 'GOROOT', rootPath: '/usr/local/go/src' },
    kind: 'library',
    disabled: false,
    ...overrides,
  };
}

/** 菜单项 label 序列（separator 记作 `---`）。 */
function labels(items: ReturnType<typeof buildExternalContextMenuItems>): string[] {
  return items.map((item) => ('separator' in item && item.separator ? '---' : item.label));
}

const FORBIDDEN = ['New File', 'New Folder', 'Rename', 'Delete', 'Move'];

describe('buildExternalContextMenuItems — IDEA 式只读操作集', () => {
  it('顶层节点只给「全部重新探测」', () => {
    const c = ctx();
    const items = buildExternalContextMenuItems(null, c);
    expect(labels(items)).toEqual(['Rescan Toolchains']);
    (items[0] as { action: () => void }).action();
    expect(c.rescanAll).toHaveBeenCalled();
  });

  it('库根：无「打开」、有复制/显示/重新加载/重新探测，且无任何变更类项', () => {
    const c = ctx();
    const items = buildExternalContextMenuItems(meta(), c);
    expect(labels(items)).toEqual([
      'Copy Path',
      '---',
      'Reveal in File Manager',
      '---',
      'Reload',
      'Rescan Toolchain',
    ]);
    for (const forbidden of FORBIDDEN) expect(labels(items)).not.toContain(forbidden);
  });

  it('文件：主操作打开 + 复制路径/相对路径，无变更类项', () => {
    const c = ctx();
    const items = buildExternalContextMenuItems(
      meta({ kind: 'file', id: '/usr/local/go/src/fmt/print.go' }),
      c,
    );
    expect(labels(items)).toEqual([
      'Open in Editor',
      '---',
      'Copy Path',
      'Copy Relative Path',
      '---',
      'Reveal in File Manager',
      '---',
      'Reload',
      'Rescan Toolchain',
    ]);
    (items[0] as { action: () => void }).action();
    expect(c.openFile).toHaveBeenCalledWith('/usr/local/go/src/fmt/print.go');
  });

  it('不可用根：hint 以禁用项呈现，且不提供「重新加载」（无子项可列）', () => {
    const items = buildExternalContextMenuItems(
      meta({ disabled: true, hint: 'rustup component add rust-src' }),
      ctx(),
    );
    const hintItem = items.find(
      (item) => !('separator' in item && item.separator) && item.label.includes('rustup'),
    );
    expect(hintItem).toMatchObject({ disabled: true });
    expect(labels(items)).not.toContain('Reload');
    expect(labels(items)).toContain('Rescan Toolchain');
  });

  it('远程项目：Reveal 不可用（宿主无法在远端文件管理器显示）', () => {
    const items = buildExternalContextMenuItems(
      meta({ kind: 'file', id: '/usr/local/go/src/fmt/print.go' }),
      ctx({ isLocal: false }),
    );
    expect(labels(items)).not.toContain('Reveal in File Manager');
  });

  it('归档节点：无 Reveal、复制给 archive!/entry 合成形态、重新加载文案点明归档', () => {
    const c = ctx();
    const archiveMeta = meta({
      kind: 'file',
      id: 'extlib:archive:/jdk/lib/src.zip:java.base/java/lang/String.java',
      rootPath: '/jdk/lib/src.zip',
      archive: { archivePath: '/jdk/lib/src.zip', entryPath: 'java.base/java/lang/String.java' },
    });
    const items = buildExternalContextMenuItems(archiveMeta, c);
    expect(labels(items)).not.toContain('Reveal in File Manager');
    expect(labels(items)).toContain('Reload Archive');

    const copy = items.find(
      (item) => !('separator' in item && item.separator) && item.label === 'Copy Path',
    ) as { action: () => void };
    copy.action();
    expect(c.copyToClipboard).toHaveBeenCalledWith(
      '/jdk/lib/src.zip!/java.base/java/lang/String.java',
      'path',
    );
    expect(archiveDisplayPath(archiveMeta)).toBe(
      '/jdk/lib/src.zip!/java.base/java/lang/String.java',
    );
  });
});
