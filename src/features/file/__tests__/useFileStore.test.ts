// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useFileStore } from '@/features/file/store';
import type { DirTreeResult, FileNode } from '@/shared/types';
import { deferred } from '@/testing/async';
import { createDirNode as dirNode, createFileNode as fileNode } from '@/testing/factories';

const OWNER = 'p1:/proj';

/** 目录读取结果包装：既有用例默认不截断，truncated 断言单独传入。 */
function dirResult(nodes: FileNode[], truncated = false): DirTreeResult {
  return { nodes, truncated };
}

beforeEach(() => {
  useFileStore.getState().reset();
});

describe('useFileStore 扁平目录缓存', () => {
  it('loadDir 成功写入目录缓存并标记 loaded（缓存只存一级条目，嵌套子目录 seed 进缓存）', async () => {
    const loader = vi
      .fn()
      .mockResolvedValue(
        dirResult([
          dirNode('src', 'src', [fileNode('a.ts', 'src/a.ts')]),
          fileNode('b.ts', 'b.ts'),
        ]),
      );

    await useFileStore.getState().loadDir(OWNER, '', loader);

    const s = useFileStore.getState();
    expect(s.owner).toBe(OWNER);
    expect(s.dirs['']).toEqual([dirNode('src', 'src'), fileNode('b.ts', 'b.ts')]);
    expect(s.loadStates['']).toBe('loaded');
    // 嵌套子目录被 seed：展开 src 时直接命中缓存，无需再请求
    expect(s.dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);
    expect(s.loadStates['src']).toBe('loaded');
    expect(loader).toHaveBeenCalledOnce();
  });

  it('嵌套子目录 seed 进缓存：展开命中缓存，不重复请求', async () => {
    const loader = vi
      .fn()
      .mockResolvedValue(
        dirResult([
          dirNode('src', 'src', [
            dirNode('utils', 'src/utils', [fileNode('b.ts', 'src/utils/b.ts')]),
          ]),
          fileNode('a.ts', 'src/a.ts'),
        ]),
      );

    await useFileStore.getState().loadDir(OWNER, '', loader);

    const s = useFileStore.getState();
    expect(s.dirs['']).toEqual([dirNode('src', 'src'), fileNode('a.ts', 'src/a.ts')]);
    expect(s.dirs['src']).toEqual([dirNode('utils', 'src/utils')]);
    expect(s.dirs['src/utils']).toEqual([fileNode('b.ts', 'src/utils/b.ts')]);
    expect(s.loadStates['src']).toBe('loaded');
    expect(s.loadStates['src/utils']).toBe('loaded');

    // 已 seed 的目录再次 loadDir 幂等跳过：不会重复请求
    const expandLoader = vi.fn().mockResolvedValue(dirResult([fileNode('x.ts', 'src/x.ts')]));
    await useFileStore.getState().loadDir(OWNER, 'src', expandLoader);
    expect(expandLoader).not.toHaveBeenCalled();
    expect(s.dirs['src']).toEqual([dirNode('utils', 'src/utils')]);
  });

  it('seed 不覆盖已加载的子目录：根刷新保留展开目录的最新缓存', async () => {
    // 先通过懒加载写入 src 缓存（新内容）
    await useFileStore
      .getState()
      .loadDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('new.ts', 'src/new.ts')])));

    // 根刷新返回旧的嵌套树（src 下是旧内容）
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () =>
        Promise.resolve(dirResult([dirNode('src', 'src', [fileNode('old.ts', 'src/old.ts')])])),
      );

    const s = useFileStore.getState();
    expect(s.dirs['']).toEqual([dirNode('src', 'src')]);
    // 已加载的 src 缓存不被根刷新覆盖
    expect(s.dirs['src']).toEqual([fileNode('new.ts', 'src/new.ts')]);
    expect(s.loadStates['src']).toBe('loaded');
  });

  it('空 children 的目录不 seed：展开时仍按需请求（保留穿透语义）', async () => {
    const loader = vi
      .fn()
      .mockResolvedValue(dirResult([dirNode('locked', 'locked'), fileNode('a.ts', 'a.ts')]));

    await useFileStore.getState().loadDir(OWNER, '', loader);

    const s = useFileStore.getState();
    expect(s.dirs['']).toEqual([dirNode('locked', 'locked'), fileNode('a.ts', 'a.ts')]);
    // 空目录未被 seed：展开 locked 时发起请求
    expect(s.dirs['locked']).toBeUndefined();
    expect(s.loadStates['locked']).toBeUndefined();
  });

  it('seed 不打断加载中的目录：根刷新不覆盖在途请求的 loading 态', async () => {
    // 1. 建立 owner + 根缓存
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));

    // 2. 展开 src 发起在途请求（loading、无缓存）
    const srcDeferred = deferred<DirTreeResult>();
    const pSrc = useFileStore.getState().loadDir(OWNER, 'src', () => srcDeferred.promise);
    expect(useFileStore.getState().loadStates['src']).toBe('loading');

    // 3. 根刷新返回嵌套树（src 的旧快照，含子项）
    await useFileStore
      .getState()
      .loadDir(
        OWNER,
        '',
        () =>
          Promise.resolve(dirResult([dirNode('src', 'src', [fileNode('old.ts', 'src/old.ts')])])),
        { force: true, silent: true },
      );

    // seed 不应把在途请求的 src 置 loaded，也不写入旧快照
    expect(useFileStore.getState().loadStates['src']).toBe('loading');
    expect(useFileStore.getState().dirs['src']).toBeUndefined();

    // 4. src 请求返回真实内容：最终一致
    srcDeferred.resolve(dirResult([fileNode('new.ts', 'src/new.ts')]));
    await pSrc;
    const finalState = useFileStore.getState();
    expect(finalState.dirs['src']).toEqual([fileNode('new.ts', 'src/new.ts')]);
    expect(finalState.loadStates['src']).toBe('loaded');
  });

  it('加载期间标记 loading', async () => {
    const d = deferred<DirTreeResult>();
    const p = useFileStore.getState().loadDir(OWNER, '', () => d.promise);
    expect(useFileStore.getState().loadStates['']).toBe('loading');
    d.resolve(dirResult([fileNode('a.ts', 'a.ts')]));
    await p;
    expect(useFileStore.getState().loadStates['']).toBe('loaded');
  });

  it('并发加载同一目录：过期响应（token 不匹配）被丢弃，最后一次为准', async () => {
    const first = deferred<DirTreeResult>();
    const second = deferred<DirTreeResult>();
    const p1 = useFileStore.getState().loadDir(OWNER, 'src', () => first.promise);
    const p2 = useFileStore.getState().loadDir(OWNER, 'src', () => second.promise);

    second.resolve(dirResult([fileNode('b.ts', 'src/b.ts')]));
    await p2;
    first.resolve(dirResult([fileNode('a.ts', 'src/a.ts')]));
    await p1;

    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('b.ts', 'src/b.ts')]);
  });

  it('切换 owner：旧缓存与旧响应作废，新 owner 响应写入', async () => {
    const stale = deferred<DirTreeResult>();
    const pStale = useFileStore.getState().loadDir(OWNER, '', () => stale.promise);

    await useFileStore
      .getState()
      .loadDir('p2:/proj2', '', () => Promise.resolve(dirResult([fileNode('x.ts', 'x.ts')])));

    stale.resolve(dirResult([fileNode('old.ts', 'old.ts')]));
    await pStale;

    const s = useFileStore.getState();
    expect(s.owner).toBe('p2:/proj2');
    expect(s.dirs['']).toEqual([fileNode('x.ts', 'x.ts')]);
    expect(s.dirs['']).not.toContainEqual(fileNode('old.ts', 'old.ts'));
  });

  it('加载失败：标记 error 且保留旧目录内容（绝不置空）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));

    await useFileStore
      .getState()
      .loadDir(OWNER, 'src', () => Promise.reject(new Error('disk busy')), { force: true });

    const s = useFileStore.getState();
    expect(s.loadStates['src']).toBe('error');
    expect(s.dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);
  });

  it('首次失败无旧内容：标记 error，不写入空缓存', async () => {
    await useFileStore.getState().loadDir(OWNER, 'src', () => Promise.reject(new Error('boom')));
    expect(useFileStore.getState().loadStates['src']).toBe('error');
    expect(useFileStore.getState().dirs['src']).toBeUndefined();
  });

  it('silent 后台刷新：已有内容时不切换 loading 态，成功仍更新缓存', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([fileNode('old.ts', 'old.ts')])));

    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([fileNode('new.ts', 'new.ts')])), {
        silent: true,
      });

    const s = useFileStore.getState();
    expect(s.loadStates['']).toBe('loaded');
    expect(s.dirs['']).toEqual([fileNode('new.ts', 'new.ts')]);
  });

  it('silent 后台刷新失败：保留旧内容并标记 error（供 UI 重试）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([fileNode('old.ts', 'old.ts')])));

    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.reject(new Error('boom')), { silent: true });

    const s = useFileStore.getState();
    expect(s.loadStates['']).toBe('error');
    expect(s.dirs['']).toEqual([fileNode('old.ts', 'old.ts')]);
  });

  it('刷新根目录不触碰已加载的子目录缓存（根治展开目录被整树覆盖）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));

    await useFileStore
      .getState()
      .loadDir(OWNER, '', () =>
        Promise.resolve(dirResult([dirNode('src', 'src'), fileNode('new.md', 'new.md')])),
      );

    const s = useFileStore.getState();
    expect(s.dirs['']).toEqual([dirNode('src', 'src'), fileNode('new.md', 'new.md')]);
    expect(s.dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);
  });

  it('幂等：已加载目录再次 loadDir 不发起重复请求', async () => {
    const loader = vi.fn().mockResolvedValue(dirResult([fileNode('a.ts', 'src/a.ts')]));
    await useFileStore.getState().loadDir(OWNER, 'src', loader);
    await useFileStore.getState().loadDir(OWNER, 'src', loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('加载中重复调用：token 递增，最后一次为准（不跳过，防乱序）', async () => {
    const loader = vi.fn().mockResolvedValue(dirResult([fileNode('a.ts', 'src/a.ts')]));
    const p1 = useFileStore.getState().loadDir(OWNER, 'src', loader);
    const p2 = useFileStore.getState().loadDir(OWNER, 'src', loader);
    await Promise.all([p1, p2]);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);
  });

  it('force 强制重新加载（刷新场景）', async () => {
    const loader1 = vi.fn().mockResolvedValue(dirResult([fileNode('old.ts', 'src/old.ts')]));
    const loader2 = vi.fn().mockResolvedValue(dirResult([fileNode('new.ts', 'src/new.ts')]));
    await useFileStore.getState().loadDir(OWNER, 'src', loader1);
    await useFileStore.getState().loadDir(OWNER, 'src', loader2, { force: true });
    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('new.ts', 'src/new.ts')]);
    expect(loader2).toHaveBeenCalledTimes(1);
  });

  it('error 后再次 loadDir 自动重试（无需 force）', async () => {
    await useFileStore.getState().loadDir(OWNER, 'src', () => Promise.reject(new Error('boom')));
    const loader = vi.fn().mockResolvedValue(dirResult([fileNode('a.ts', 'src/a.ts')]));
    await useFileStore.getState().loadDir(OWNER, 'src', loader);
    expect(useFileStore.getState().loadStates['src']).toBe('loaded');
    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);
  });

  it('reset 清空归属与全部缓存', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([fileNode('a.ts', 'a.ts')])));
    useFileStore.getState().reset();
    const s = useFileStore.getState();
    expect(s.owner).toBeNull();
    expect(s.dirs).toEqual({});
    expect(s.loadStates).toEqual({});
    expect(s.truncatedDirs).toEqual({});
    expect(s.requests).toEqual({});
  });

  it('refreshTree 强制重载根目录（root 缓存更新）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([fileNode('old.ts', 'old.ts')])));

    await useFileStore
      .getState()
      .refreshTree(OWNER, () => () => Promise.resolve(dirResult([fileNode('new.ts', 'new.ts')])));

    const s = useFileStore.getState();
    expect(s.loadStates['']).toBe('loaded');
    expect(s.dirs['']).toEqual([fileNode('new.ts', 'new.ts')]);
  });

  it('refreshTree 重载根 + 所有已加载子目录（移动文件在两处缓存都反映）', async () => {
    // 先加载根 + 展开目录 src（旧内容 a.ts）
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () =>
        Promise.resolve(dirResult([dirNode('src', 'src'), fileNode('b.ts', 'b.ts')])),
      );
    await useFileStore
      .getState()
      .loadDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));

    // 移动 a.ts → b.ts：新树根无变化，src 内容变化；旧目录 src/old 删除
    const loaderFor = (dirPath: string) => () =>
      Promise.resolve(
        dirPath === 'src'
          ? dirResult([fileNode('moved.ts', 'src/moved.ts')])
          : dirResult([dirNode('src', 'src'), fileNode('b.ts', 'b.ts')]),
      );

    await useFileStore.getState().refreshTree(OWNER, loaderFor);

    const s = useFileStore.getState();
    // 根与已加载子目录都被刷新
    expect(s.dirs['src']).toEqual([fileNode('moved.ts', 'src/moved.ts')]);
    expect(s.dirs['']).toEqual([dirNode('src', 'src'), fileNode('b.ts', 'b.ts')]);
    expect(s.loadStates['src']).toBe('loaded');
  });

  it('refreshTree 重发在途 loading 目录：旧响应晚到也不覆盖新结果（不漏掉加载窗口内的增删）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));

    // 变更发生前发起的在途读取（尚未返回，读到的可能是变更前快照）
    const staleDeferred = deferred<DirTreeResult>();
    const pStale = useFileStore.getState().loadDir(OWNER, 'src', () => staleDeferred.promise);
    expect(useFileStore.getState().loadStates['src']).toBe('loading');

    // 外部文件新增/删除事件到达：定向刷新必须覆盖在途的 src，不能直接跳过
    const refreshLoaderFor = vi.fn(
      (dirPath: string) => () =>
        Promise.resolve(
          dirPath === 'src'
            ? dirResult([fileNode('after-event.ts', 'src/after-event.ts')])
            : dirResult([dirNode('src', 'src')]),
        ),
    );
    const pRefresh = useFileStore
      .getState()
      .refreshTree(OWNER, refreshLoaderFor, { silent: true, dirs: ['src'] });
    await pRefresh;

    expect(refreshLoaderFor).toHaveBeenCalledWith('src');
    expect(useFileStore.getState().dirs['src']).toEqual([
      fileNode('after-event.ts', 'src/after-event.ts'),
    ]);

    // 旧的在途响应晚到：token 已过期，不得覆盖刷新结果
    staleDeferred.resolve(dirResult([fileNode('before-event.ts', 'src/before-event.ts')]));
    await pStale;
    expect(useFileStore.getState().dirs['src']).toEqual([
      fileNode('after-event.ts', 'src/after-event.ts'),
    ]);
  });

  it('refreshTree 后清理已删除子目录的缓存与展开态（同名重建空目录不显示旧幽灵文件）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () =>
        Promise.resolve(
          dirResult([
            dirNode('src', 'src', [dirNode('old', 'src/old'), dirNode('keep', 'src/keep')]),
          ]),
        ),
      );
    await useFileStore
      .getState()
      .expandDir(OWNER, 'src/old', () =>
        Promise.resolve(dirResult([fileNode('ghost.ts', 'src/old/ghost.ts')])),
      );
    await useFileStore
      .getState()
      .expandDir(OWNER, 'src/keep', () =>
        Promise.resolve(dirResult([fileNode('kept.ts', 'src/keep/kept.ts')])),
      );
    expect(useFileStore.getState().expandedDirs.has('src/old')).toBe(true);

    // 外部删除 src/old（src/keep 保留）
    await useFileStore.getState().refreshTree(OWNER, (dirPath) => () => {
      if (dirPath === '') {
        return Promise.resolve(dirResult([dirNode('src', 'src')]));
      }
      if (dirPath === 'src') {
        return Promise.resolve(dirResult([dirNode('keep', 'src/keep')]));
      }
      if (dirPath === 'src/keep') {
        return Promise.resolve(dirResult([fileNode('kept.ts', 'src/keep/kept.ts')]));
      }
      // 即使被删目录的在途刷新响应晚到，也不能让它复活
      return Promise.resolve(dirResult([fileNode('ghost.ts', 'src/old/ghost.ts')]));
    });

    const s = useFileStore.getState();
    expect(s.dirs['src/old']).toBeUndefined();
    expect(s.loadStates['src/old']).toBeUndefined();
    expect(s.expandedDirs.has('src/old')).toBe(false);
    expect(s.dirs['src/keep']).toEqual([fileNode('kept.ts', 'src/keep/kept.ts')]);
    expect(s.expandedDirs.has('src/keep')).toBe(true);

    // 同名重建一个空目录再展开：必须真的去磁盘读，而不是命中旧的已删缓存
    const rel = useFileStore
      .getState()
      .expandDir(OWNER, 'src/old', () => Promise.resolve(dirResult([])));
    await rel;
    expect(useFileStore.getState().dirs['src/old']).toEqual([]);
  });

  it('定向刷新（S2-2）：dirs 命中目录重载，未命中目录缓存保持不动', async () => {
    // 已加载根 + src + docs 三个桶
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () =>
        Promise.resolve(dirResult([dirNode('src', 'src'), dirNode('docs', 'docs')])),
      );
    await useFileStore
      .getState()
      .loadDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));
    await useFileStore
      .getState()
      .loadDir(OWNER, 'docs', () => Promise.resolve(dirResult([fileNode('d.md', 'docs/d.md')])));

    // 事件只影响 src：只有 src 的 loader 会被调用
    const loaderFor = vi.fn(
      (dirPath: string) => () =>
        Promise.resolve(
          dirPath === ''
            ? dirResult([dirNode('src', 'src'), dirNode('docs', 'docs')])
            : dirResult([fileNode('b.ts', `src/b.ts`)]),
        ),
    );
    await useFileStore.getState().refreshTree(OWNER, loaderFor, { silent: true, dirs: ['src'] });

    // 只命中 src 桶；根与 docs 未被触碰
    const calledPaths = loaderFor.mock.calls.map(([p]) => p);
    expect(calledPaths).toEqual(['src']);
    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('b.ts', 'src/b.ts')]);
    expect(useFileStore.getState().dirs['docs']).toEqual([fileNode('d.md', 'docs/d.md')]);
  });

  it('dirs 为空数组 = 全量兜底（watcher overflow / 手动刷新语义）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));
    await useFileStore
      .getState()
      .loadDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));

    const loaderFor = (dirPath: string) => () =>
      Promise.resolve(
        dirPath === ''
          ? dirResult([dirNode('src', 'src')])
          : dirResult([fileNode('b.ts', 'src/b.ts')]),
      );
    await useFileStore.getState().refreshTree(OWNER, loaderFor, { silent: true, dirs: [] });

    // 全量刷新：根与已加载子目录全部重载
    expect(useFileStore.getState().dirs['']).toEqual([dirNode('src', 'src')]);
    expect(useFileStore.getState().dirs['src']).toEqual([fileNode('b.ts', 'src/b.ts')]);
  });

  it('refreshTree silent 后台刷新：不切换 loading 态，新数据到达前保留旧内容', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([fileNode('old.ts', 'old.ts')])));

    const p = useFileStore
      .getState()
      .refreshTree(OWNER, () => () => Promise.resolve(dirResult([fileNode('new.ts', 'new.ts')])), {
        silent: true,
      });
    // silent 刷新不进入 loading
    expect(useFileStore.getState().loadStates['']).toBe('loaded');
    await p;
    // 数据到达后更新
    expect(useFileStore.getState().dirs['']).toEqual([fileNode('new.ts', 'new.ts')]);
  });

  it('loadDir 记录每目录 truncated 标记（R7 / 红线 4）：截断目录置 true，未截断置 false', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('big', 'big')])));
    await useFileStore
      .getState()
      .loadDir(OWNER, 'big', () => Promise.resolve(dirResult([fileNode('a.o', 'big/a.o')], true)));

    const s = useFileStore.getState();
    expect(s.truncatedDirs['big']).toBe(true);
    expect(s.truncatedDirs['']).toBe(false);
  });

  it('切换 owner 清空旧截断标记（不同归属的截断语义不串台）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([fileNode('a.ts', 'a.ts')], true)));
    expect(useFileStore.getState().truncatedDirs['']).toBe(true);

    await useFileStore
      .getState()
      .loadDir('p2:/proj2', '', () => Promise.resolve(dirResult([fileNode('x.ts', 'x.ts')])));
    expect(useFileStore.getState().truncatedDirs).toEqual({ '': false });
  });
});

describe('useFileStore 展开态（展开态与目录缓存同槽、同生命周期）', () => {
  it('toggleDir 展开：展开态与内容就绪一次建立', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));

    const loader = vi.fn().mockResolvedValue(dirResult([fileNode('a.ts', 'src/a.ts')]));

    await useFileStore.getState().toggleDir(OWNER, 'src', loader);

    const s = useFileStore.getState();
    expect(s.expandedDirs.has('src')).toBe(true);
    expect(s.loadStates['src']).toBe('loaded');
    expect(s.dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);
    expect(loader).toHaveBeenCalledOnce();
  });

  it('toggleDir 收起：展开态移除但缓存保留（再展开零请求）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));
    const loader = vi.fn().mockResolvedValue(dirResult([fileNode('a.ts', 'src/a.ts')]));
    await useFileStore.getState().toggleDir(OWNER, 'src', loader);

    const secondLoader = vi.fn().mockResolvedValue(dirResult([]));
    await useFileStore.getState().toggleDir(OWNER, 'src', secondLoader);

    const s = useFileStore.getState();
    expect(s.expandedDirs.has('src')).toBe(false);
    // 缓存保留：折叠不丢数据，再展开命中缓存不发请求
    expect(s.dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);
    expect(s.loadStates['src']).toBe('loaded');
    expect(secondLoader).not.toHaveBeenCalled();
  });

  it('切换 owner：展开态随缓存一起丢弃（不残留上一项目的展开路径）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));
    await useFileStore
      .getState()
      .toggleDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));
    expect(useFileStore.getState().expandedDirs.has('src')).toBe(true);

    // 切到另一项目：owner 跳变
    await useFileStore
      .getState()
      .loadDir('p2:/proj2', '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));

    const s = useFileStore.getState();
    // 核心：展开态不得跨项目存活 —— 否则新项目里该路径「已展开但无缓存」
    expect(s.expandedDirs.size).toBe(0);
    expect(s.dirs['src']).toBeUndefined();
  });

  it('collapseAll 清空展开态但保留缓存（不牺牲再展开的零请求）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));
    await useFileStore
      .getState()
      .toggleDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));

    useFileStore.getState().collapseAll();

    const s = useFileStore.getState();
    expect(s.expandedDirs.size).toBe(0);
    expect(s.dirs['src']).toEqual([fileNode('a.ts', 'src/a.ts')]);
  });

  it('单级加载失败：目录保持展开并标 error（红灯可重试，不静默丢展开态）', async () => {
    await useFileStore
      .getState()
      .toggleDir(OWNER, 'src', () => Promise.reject(new Error('disk busy')));

    const s = useFileStore.getState();
    expect(s.expandedDirs.has('src')).toBe(true);
    expect(s.loadStates['src']).toBe('error');
  });
});

describe('useFileStore expandDir vs toggleDir：确保展开 ≠ 翻转', () => {
  it('expandDir 对已展开目录不收起（幂等确保展开）', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));
    await useFileStore
      .getState()
      .expandDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));
    expect(useFileStore.getState().expandedDirs.has('src')).toBe(true);

    // 再次 expandDir（模拟重复定位 / 联动）：必须是「确保展开」而非收起
    await useFileStore
      .getState()
      .expandDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));
    expect(useFileStore.getState().expandedDirs.has('src')).toBe(true);
  });

  it('toggleDir 才是翻转：已展开 → 收起', async () => {
    await useFileStore
      .getState()
      .loadDir(OWNER, '', () => Promise.resolve(dirResult([dirNode('src', 'src')])));
    await useFileStore
      .getState()
      .expandDir(OWNER, 'src', () => Promise.resolve(dirResult([fileNode('a.ts', 'src/a.ts')])));

    await useFileStore.getState().toggleDir(OWNER, 'src', () => Promise.resolve(dirResult([])));
    expect(useFileStore.getState().expandedDirs.has('src')).toBe(false);
  });
});
