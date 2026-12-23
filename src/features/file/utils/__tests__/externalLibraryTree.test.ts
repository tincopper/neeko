// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { LspExternalRootSnapshotDto } from '@/features/lsp/api/lspApiTypes';
import type { FileNode } from '@/shared/types';

import {
  buildExternalChildren,
  buildExternalTreeModel,
  deriveLanguagesFromDirs,
  EXTERNAL_LIBRARIES_ROOT_ID,
  planExternalLocate,
  type ExternalNodeMeta,
} from '../externalLibraryTree';

function snapshot(
  languageId: string,
  roots: LspExternalRootSnapshotDto['roots'],
  entries: LspExternalRootSnapshotDto['entries'] = [],
): LspExternalRootSnapshotDto {
  return { projectPath: '/repo', languageId, roots, entries };
}

describe('externalLibraryTree — 纯模型', () => {
  it('无根/条目快照不渲染顶层节点', () => {
    const model = buildExternalTreeModel([{ languageId: 'go', snapshot: snapshot('go', []) }]);
    expect(model.topNode).toBeNull();
    expect(model.libraryNodes).toEqual([]);
  });

  it('库根一级分组（含计数），依赖条目嵌套在 DependencyCache 根下', () => {
    const model = buildExternalTreeModel([
      {
        languageId: 'go',
        snapshot: snapshot(
          'go',
          [
            {
              kind: 'sdkStdlib',
              label: 'GOROOT',
              path: '/usr/local/go/src',
              languageId: 'go',
              available: true,
            },
            {
              kind: 'dependencyCache',
              label: 'Module Cache',
              path: '/home/dev/go/pkg/mod',
              languageId: 'go',
              available: true,
            },
          ],
          [
            {
              kind: 'dependencyCache',
              label: 'testify@v1.9.0',
              path: '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0',
              languageId: 'go',
              available: true,
            },
          ],
        ),
      },
    ]);

    expect(model.topNode?.path).toBe(EXTERNAL_LIBRARIES_ROOT_ID);
    expect(model.topNode?.external).toMatchObject({ syntheticRoot: true, count: 2 });
    expect(model.libraryNodes.map((n) => n.name)).toEqual(['GOROOT', 'Module Cache']);
    // 行上不再渲染分类徽标（SdkStdlib / DependencyCache 是实现细节）
    expect(model.libraryNodes[0]?.external?.kind).toBeUndefined();
    expect(model.libraryNodes[1]?.external?.kind).toBeUndefined();

    const preset = model.presetChildren.get('/home/dev/go/pkg/mod');
    expect(preset?.map((n) => n.path)).toEqual([
      '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0',
    ]);
    // 条目文件用条目 origin（最长前缀语义）
    expect(
      model.meta.get('/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0')?.origin,
    ).toEqual({
      kind: 'dependencyCache',
      label: 'testify@v1.9.0',
      rootPath: '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0',
    });
  });

  it('不可用根渲染为禁用态并带 hint（如缺 rust-src 的 rust stdlib）', () => {
    const model = buildExternalTreeModel([
      {
        languageId: 'rust',
        snapshot: snapshot('rust', [
          {
            kind: 'sdkStdlib',
            label: 'rust stdlib',
            path: '/rust/library',
            languageId: 'rust',
            available: false,
            hint: 'rustup component add rust-src',
          },
        ]),
      },
    ]);

    expect(model.topNode).not.toBeNull();
    const node = model.libraryNodes[0];
    expect(node?.external).toMatchObject({
      disabled: true,
      hint: 'rustup component add rust-src',
    });
    expect(model.meta.get('/rust/library')).toMatchObject({
      disabled: true,
      hint: 'rustup component add rust-src',
    });
  });

  it('buildExternalChildren：目录在前、文件在后（只读）', () => {
    const parent: ExternalNodeMeta = {
      languageId: 'go',
      rootPath: '/usr/local/go/src',
      id: '/usr/local/go/src',
      origin: { kind: 'sdkStdlib', label: 'GOROOT', rootPath: '/usr/local/go/src' },
      kind: 'library',
      disabled: false,
    };
    const { nodes, meta } = buildExternalChildren(parent, {
      dirs: ['/usr/local/go/src/fmt'],
      files: ['/usr/local/go/src/main.go'],
      archiveDirs: [],
      archiveFiles: [],
      archiveHasSources: true,
      truncated: false,
    });

    expect(nodes.map((n) => n.name)).toEqual(['fmt', 'main.go']);
    expect(nodes[1]?.external).toMatchObject({ readOnly: true });
    expect(nodes[1]?.is_dir).toBe(false);
    expect(meta.find((m) => m.id === '/usr/local/go/src/fmt')?.kind).toBe('dir');
    // 子节点继承父 origin（文件打开时写入 tab 的 origin）
    expect(meta.find((m) => m.id === '/usr/local/go/src/main.go')?.origin).toEqual(parent.origin);
  });

  it('归档根：条目可展开为包目录、叶子为只读文件（IDEA 式浏览，不是禁用行）', () => {
    const parent: ExternalNodeMeta = {
      languageId: 'java',
      rootPath: '/jdk/lib/src.zip',
      id: '/jdk/lib/src.zip',
      origin: { kind: 'archive', label: 'JDK Sources', rootPath: '/jdk/lib/src.zip' },
      kind: 'library',
      disabled: false,
      archive: { archivePath: '/jdk/lib/src.zip', entryPath: '' },
    };
    const { nodes, meta } = buildExternalChildren(parent, {
      dirs: [],
      files: [],
      archiveDirs: ['java.base'],
      archiveFiles: [],
      archiveHasSources: true,
      truncated: false,
    });

    expect(nodes.map((n) => n.name)).toEqual(['java.base']);
    const moduleNode = nodes[0];
    expect(moduleNode?.is_dir).toBe(true);
    // 关键：模块行**不再是禁用态**（可展开）
    expect(moduleNode?.external?.disabled).toBeUndefined();
    const moduleMeta = meta[0];
    expect(moduleMeta?.archive).toEqual({
      archivePath: '/jdk/lib/src.zip',
      entryPath: 'java.base',
    });

    // 叶子：条目身份是合成 id（不是文件系统路径），并携带归档上下文
    const leafParent: ExternalNodeMeta = moduleMeta as ExternalNodeMeta;
    const leaf = buildExternalChildren(leafParent, {
      dirs: [],
      files: [],
      archiveDirs: [],
      archiveFiles: ['java.base/java/lang/String.java'],
      truncated: false,
    });
    expect(leaf.nodes[0]?.name).toBe('String.java');
    expect(leaf.nodes[0]?.is_dir).toBe(false);
    expect(leaf.nodes[0]?.external).toMatchObject({ readOnly: true });
    expect(leaf.meta[0]?.kind).toBe('file');
    expect(leaf.meta[0]?.archive).toEqual({
      archivePath: '/jdk/lib/src.zip',
      entryPath: 'java.base/java/lang/String.java',
    });
  });

  /// 同一路径同时出现在 archiveDirs 与 archiveFiles 时只能渲染**一行**。
  ///
  /// 回归（2026-12-17 实测）：后端曾把 zip 的目录条目（`META-INF/`）当成叶子文件，
  /// 于是 `META-INF` 既在 dirs 又在 files ⇒ 两个 id 相同的节点 ⇒ React key 冲突
  /// ⇒ 两行叠在同一个 translateY（截图里 `META-INF` / `cn` 各显示两份且互相覆盖）。
  it('归档子项 id 唯一：目录与文件重名时只渲染目录一行', () => {
    const parent: ExternalNodeMeta = {
      languageId: 'java',
      rootPath: '/m2/hutool-core-5.8.22.jar',
      id: '/m2/hutool-core-5.8.22.jar',
      origin: { kind: 'dependency', label: 'Maven Repository', rootPath: '/m2' },
      kind: 'library',
      disabled: false,
      archive: { archivePath: '/m2/hutool-core-5.8.22.jar', entryPath: '' },
    };
    const { nodes } = buildExternalChildren(parent, {
      dirs: [],
      files: [],
      archiveDirs: ['META-INF', 'cn'],
      archiveFiles: ['META-INF', 'cn', 'root.txt'],
      archiveHasSources: true,
      truncated: false,
    });
    const ids = nodes.map((n) => n.path);
    expect(new Set(ids).size).toBe(ids.length);
    expect(nodes.map((n) => n.name)).toEqual(['META-INF', 'cn', 'root.txt']);
    // 目录优先：重名路径按目录渲染（is_dir 为 true）
    expect(nodes[0]?.is_dir).toBe(true);
    expect(nodes[1]?.is_dir).toBe(true);
  });

  it('deriveLanguagesFromDirs 从已加载目录的文件扩展名推导语言（唯一排序）', () => {
    const dirs: Record<string, FileNode[]> = {
      '': [
        { name: 'main.go', path: 'main.go', is_dir: false, children: [] },
        { name: 'internal', path: 'internal', is_dir: true, children: [] },
      ],
      internal: [
        { name: 'lib.rs', path: 'internal/lib.rs', is_dir: false, children: [] },
        { name: 'Main.java', path: 'internal/Main.java', is_dir: false, children: [] },
        { name: 'README.md', path: 'internal/README.md', is_dir: false, children: [] },
      ],
    };
    expect(deriveLanguagesFromDirs(dirs)).toEqual(['go', 'java', 'rust']);
  });

  it('依赖根下的 .jar 渲染为可展开库节点（IDEA jar 模型，不是被过滤掉的空目录）', () => {
    const parent: ExternalNodeMeta = {
      languageId: 'java',
      rootPath: '/home/u/.m2/repository',
      id: '/home/u/.m2/repository',
      origin: {
        kind: 'dependencyCache',
        label: 'Maven Repository',
        rootPath: '/home/u/.m2/repository',
      },
      kind: 'library',
      disabled: false,
    };
    const { nodes, meta } = buildExternalChildren(parent, {
      dirs: ['/home/u/.m2/repository/com'],
      files: [],
      archiveDirs: [],
      archiveFiles: [],
      archiveHasSources: true,
      archiveContainers: ['/home/u/.m2/repository/com/example/demo-1.0.jar'],
      truncated: false,
    });

    const jar = nodes.find((n) => n.name === 'demo-1.0.jar');
    expect(jar).toBeDefined();
    // 文件形态（is_dir=false），但标记可展开
    expect(jar?.is_dir).toBe(false);
    expect(jar?.external).toMatchObject({ expandable: true });

    const jarMeta = meta.find((m) => m.id === '/home/u/.m2/repository/com/example/demo-1.0.jar');
    expect(jarMeta?.expandableArchive).toBe(true);
    // 归档上下文指向 jar 自身（展开时从归档根开始列）
    expect(jarMeta?.archive).toEqual({
      archivePath: '/home/u/.m2/repository/com/example/demo-1.0.jar',
      entryPath: '',
    });
  });

  it('无源码的二进制 jar：不铺任何子行；下载图标挂在 jar 行尾（hover 提示文件名）', () => {
    const origin: ExternalNodeMeta['origin'] = {
      kind: 'dependencyCache',
      label: 'Maven Repository',
      rootPath: '/home/u/.m2/repository',
    };
    // ① 展开「有源码 jar」那一层（archiveHasSources=false 不该发生，但防御性不铺行）
    const expanded = buildExternalChildren(
      {
        languageId: 'java',
        rootPath: '/home/u/.m2/repository',
        id: '/home/u/.m2/repository/com/example/demo-1.0-sources.jar',
        origin,
        kind: 'file',
        disabled: false,
        archive: {
          archivePath: '/home/u/.m2/repository/com/example/demo-1.0-sources.jar',
          entryPath: '',
        },
      },
      {
        dirs: [],
        files: [],
        archiveDirs: ['com/example'],
        archiveFiles: [],
        archiveHasSources: false,
        archiveContainers: [],
        downloadableArchives: [],
        truncated: false,
      },
    );
    expect(expanded.nodes).toEqual([]);

    // ② 目录层列举：缺源码的 jar 既不是 archiveContainers（不可展开），也不占额外行；
    //    它自己那一行带下载图标 + hover 提示（文件名由后端给）。
    const listed = buildExternalChildren(
      {
        languageId: 'java',
        rootPath: '/home/u/.m2/repository',
        id: '/home/u/.m2/repository/com/example',
        origin,
        kind: 'dir',
        disabled: false,
      },
      {
        dirs: [],
        files: [],
        archiveDirs: [],
        archiveFiles: [],
        archiveHasSources: true,
        archiveContainers: [],
        downloadableArchives: [
          {
            path: '/home/u/.m2/repository/com/example/demo-1.0.jar',
            sourcesName: 'demo-1.0-sources.jar',
          },
        ],
        truncated: false,
      },
    );
    expect(listed.nodes).toHaveLength(1);
    const jar = listed.nodes[0];
    expect(jar?.name).toBe('demo-1.0.jar');
    expect(jar?.external).toMatchObject({ downloadSources: true });
    expect(jar?.external?.downloadHint).toBe('Download demo-1.0-sources.jar');
    // 不可展开（展开会得到空目录）
    expect(jar?.external?.expandable).toBeUndefined();
    expect(listed.meta[0]?.expandableArchive).toBeUndefined();
    expect(listed.meta[0]?.downloadableArchive).toBe(true);
    expect(listed.meta[0]?.archive?.archivePath).toBe(
      '/home/u/.m2/repository/com/example/demo-1.0.jar',
    );
  });

  it('有 sibling 源码 jar 的依赖：只列 jar 行且可展开（不单列 -sources.jar）', () => {
    const listed = buildExternalChildren(
      {
        languageId: 'java',
        rootPath: '/home/u/.m2/repository',
        id: '/home/u/.m2/repository/com/example',
        origin: {
          kind: 'dependencyCache',
          label: 'Maven Repository',
          rootPath: '/home/u/.m2/repository',
        },
        kind: 'dir',
        disabled: false,
      },
      {
        dirs: [],
        files: [],
        archiveDirs: [],
        archiveFiles: [],
        archiveHasSources: true,
        archiveContainers: ['/home/u/.m2/repository/com/example/demo-1.0.jar'],
        downloadableArchives: [],
        truncated: false,
      },
    );
    expect(listed.nodes).toHaveLength(1);
    expect(listed.nodes[0]?.external).toMatchObject({ expandable: true });
    expect(listed.nodes[0]?.external?.downloadSources).toBeUndefined();
  });

  it('归档子节点锚定可见归档：忽略 archiveSourcePath 的 -sources.jar', () => {
    const JAR = '/home/u/.m2/repository/com/example/demo-1.0.jar';
    const SRC = '/home/u/.m2/repository/com/example/demo-1.0-sources.jar';
    const parent: ExternalNodeMeta = {
      languageId: 'java',
      rootPath: '/home/u/.m2/repository',
      id: JAR,
      origin: {
        kind: 'dependencyCache',
        label: 'Maven Repository',
        rootPath: '/home/u/.m2/repository',
      },
      kind: 'file',
      disabled: false,
      archive: { archivePath: JAR, entryPath: '' },
      expandableArchive: true,
    };
    const { nodes, meta } = buildExternalChildren(parent, {
      dirs: [],
      files: [],
      archiveDirs: ['com/example'],
      archiveFiles: [],
      archiveSourcePath: SRC,
      archiveHasSources: true,
      truncated: false,
    });
    expect(nodes[0]?.path).toBe(`extlib:archive:${JAR}:com/example`);
    expect(meta[0]?.archive).toEqual({ archivePath: JAR, entryPath: 'com/example' });
  });
});

describe('planExternalLocate', () => {
  const goModel = buildExternalTreeModel([
    {
      languageId: 'go',
      snapshot: snapshot('go', [
        {
          kind: 'sdkStdlib',
          label: 'GOROOT',
          path: '/usr/local/go/src',
          languageId: 'go',
          available: true,
        },
      ]),
    },
  ]);

  it('external-fs：最长包含根 → 祖先链 + 叶子', () => {
    const plan = planExternalLocate(
      { kind: 'external-fs', path: '/usr/local/go/src/fmt/print.go', languageId: 'go' },
      goModel,
    );
    expect(plan).toEqual({
      expand: [EXTERNAL_LIBRARIES_ROOT_ID, '/usr/local/go/src', '/usr/local/go/src/fmt'],
      leafId: '/usr/local/go/src/fmt/print.go',
    });
  });

  it('external-fs：Windows 根保留反斜杠形态的祖先链与叶子 id', () => {
    const winModel = buildExternalTreeModel([
      {
        languageId: 'go',
        snapshot: snapshot('go', [
          {
            kind: 'sdkStdlib',
            label: 'GOROOT',
            path: 'C:\\Go\\src',
            languageId: 'go',
            available: true,
          },
        ]),
      },
    ]);
    const plan = planExternalLocate(
      { kind: 'external-fs', path: 'C:/Go/src/fmt/print.go', languageId: 'go' },
      winModel,
    );
    expect(plan).toEqual({
      expand: [EXTERNAL_LIBRARIES_ROOT_ID, 'C:\\Go\\src', 'C:\\Go\\src\\fmt'],
      leafId: 'C:\\Go\\src\\fmt\\print.go',
    });
  });

  it('external-fs：依赖条目根嵌套在库根下时，祖先链包含父库根', () => {
    const ENTRY = '/home/dev/go/pkg/mod/github.com/stretchr/testify@v1.9.0';
    const model = buildExternalTreeModel([
      {
        languageId: 'go',
        snapshot: snapshot(
          'go',
          [
            {
              kind: 'dependencyCache',
              label: 'Module Cache',
              path: '/home/dev/go/pkg/mod',
              languageId: 'go',
              available: true,
            },
          ],
          [
            {
              kind: 'dependencyCache',
              label: 'testify@v1.9.0',
              path: ENTRY,
              languageId: 'go',
              available: true,
            },
          ],
        ),
      },
    ]);
    const plan = planExternalLocate(
      { kind: 'external-fs', path: `${ENTRY}/assert/assertions.go`, languageId: 'go' },
      model,
    );
    expect(plan?.expand).toEqual([
      EXTERNAL_LIBRARIES_ROOT_ID,
      '/home/dev/go/pkg/mod',
      ENTRY,
      `${ENTRY}/assert`,
    ]);
    expect(plan?.leafId).toBe(`${ENTRY}/assert/assertions.go`);
  });

  it('同名文件位于不同库根：只定位包含目标路径的那个根', () => {
    const model = buildExternalTreeModel([
      {
        languageId: 'go',
        snapshot: snapshot('go', [
          {
            kind: 'sdkStdlib',
            label: 'SDK A',
            path: '/sdk-a/src',
            languageId: 'go',
            available: true,
          },
          {
            kind: 'sdkStdlib',
            label: 'SDK B',
            path: '/sdk-b/src',
            languageId: 'go',
            available: true,
          },
        ]),
      },
    ]);
    const plan = planExternalLocate(
      { kind: 'external-fs', path: '/sdk-b/src/fmt/print.go', languageId: 'go' },
      model,
    );
    expect(plan?.expand).toEqual([EXTERNAL_LIBRARIES_ROOT_ID, '/sdk-b/src', '/sdk-b/src/fmt']);
    expect(plan?.leafId).toBe('/sdk-b/src/fmt/print.go');
    expect(plan?.expand).not.toContain('/sdk-a/src');
  });

  it('同一目标命中多语言根：优先 tab languageId，无同语言根时回退最长根', () => {
    const model = buildExternalTreeModel([
      {
        languageId: 'go',
        snapshot: snapshot('go', [
          {
            kind: 'sdkStdlib',
            label: 'Go SDK',
            path: '/sdk',
            languageId: 'go',
            available: true,
          },
        ]),
      },
      {
        languageId: 'rust',
        snapshot: snapshot('rust', [
          {
            kind: 'sdkStdlib',
            label: 'Rust stdlib',
            path: '/sdk/src',
            languageId: 'rust',
            available: true,
          },
        ]),
      },
    ]);
    const target = '/sdk/src/lib.rs';
    const goPlan = planExternalLocate(
      { kind: 'external-fs', path: target, languageId: 'go' },
      model,
    );
    // go 根更短，但优先匹配 target.languageId → 以 /sdk 为根展开（含 /sdk）
    expect(goPlan?.expand).toContain('/sdk');
    const rustPlan = planExternalLocate(
      { kind: 'external-fs', path: target, languageId: 'rust' },
      model,
    );
    expect(rustPlan?.expand).toContain('/sdk/src');
    expect(rustPlan?.expand).not.toContain('/sdk');
    // 无同语言根 → fallback 最长根 /sdk/src
    const pyPlan = planExternalLocate(
      { kind: 'external-fs', path: target, languageId: 'python' },
      model,
    );
    expect(pyPlan?.expand).not.toContain('/sdk');
    expect(pyPlan?.expand).toContain('/sdk/src');
  });

  it('external-fs：不在任何根下 → null', () => {
    expect(
      planExternalLocate({ kind: 'external-fs', path: '/other/x.go', languageId: 'go' }, goModel),
    ).toBeNull();
  });

  it('external-archive：JDK 根 → 归档内逐级前缀', () => {
    const jdkModel = buildExternalTreeModel([
      {
        languageId: 'java',
        snapshot: snapshot('java', [
          {
            kind: 'archive',
            label: 'JDK Sources',
            path: '/jdk/lib/src.zip',
            languageId: 'java',
            available: true,
          },
        ]),
      },
    ]);
    const plan = planExternalLocate(
      {
        kind: 'external-archive',
        archivePath: '/jdk/lib/src.zip',
        entryPath: 'java.base/java/lang/String.java',
        languageId: 'java',
      },
      jdkModel,
    );
    expect(plan?.expand).toEqual([
      EXTERNAL_LIBRARIES_ROOT_ID,
      '/jdk/lib/src.zip',
      'extlib:archive:/jdk/lib/src.zip:java.base',
      'extlib:archive:/jdk/lib/src.zip:java.base/java',
      'extlib:archive:/jdk/lib/src.zip:java.base/java/lang',
    ]);
    expect(plan?.leafId).toBe('extlib:archive:/jdk/lib/src.zip:java.base/java/lang/String.java');
  });

  it('external-archive：归档节点尚未加载（Maven jar 冷启动）仍产出计划', () => {
    const JAR = '/home/u/.m2/repository/com/example/demo-1.0.jar';
    const mavenModel = buildExternalTreeModel([
      {
        languageId: 'java',
        snapshot: snapshot('java', [
          {
            kind: 'dependencyCache',
            label: 'Maven Repository',
            path: '/home/u/.m2/repository',
            languageId: 'java',
            available: true,
          },
        ]),
      },
    ]);
    expect(mavenModel.meta.has(JAR)).toBe(false);
    const plan = planExternalLocate(
      {
        kind: 'external-archive',
        archivePath: JAR,
        entryPath: 'com/example/Demo.java',
        languageId: 'java',
      },
      mavenModel,
    );
    expect(plan?.expand).toEqual([
      EXTERNAL_LIBRARIES_ROOT_ID,
      '/home/u/.m2/repository',
      '/home/u/.m2/repository/com',
      '/home/u/.m2/repository/com/example',
      JAR,
      `extlib:archive:${JAR}:com`,
      `extlib:archive:${JAR}:com/example`,
    ]);
    expect(plan?.leafId).toBe(`extlib:archive:${JAR}:com/example/Demo.java`);
  });

  it('external-archive：Windows 根下的归档祖先链跟随根分隔符', () => {
    const JAR = 'C:\\m2\\repository\\com\\example\\demo-1.0.jar';
    const winModel = buildExternalTreeModel([
      {
        languageId: 'java',
        snapshot: snapshot('java', [
          {
            kind: 'dependencyCache',
            label: 'Maven Repository',
            path: 'C:\\m2\\repository',
            languageId: 'java',
            available: true,
          },
        ]),
      },
    ]);
    const plan = planExternalLocate(
      {
        kind: 'external-archive',
        archivePath: JAR,
        entryPath: 'com/example/Demo.java',
        languageId: 'java',
      },
      winModel,
    );
    expect(plan?.expand).toEqual([
      EXTERNAL_LIBRARIES_ROOT_ID,
      'C:\\m2\\repository',
      'C:\\m2\\repository\\com',
      'C:\\m2\\repository\\com\\example',
      JAR,
      `extlib:archive:${JAR}:com`,
      `extlib:archive:${JAR}:com/example`,
    ]);
    expect(plan?.leafId).toBe(`extlib:archive:${JAR}:com/example/Demo.java`);
  });

  it('同名归档条目位于不同归档：locator 只锚定目标归档', () => {
    const entryPath = 'java.base/java/lang/String.java';
    const model = buildExternalTreeModel([
      {
        languageId: 'java',
        snapshot: snapshot('java', [
          {
            kind: 'archive',
            label: 'JDK A',
            path: '/jdk-a/lib/src.zip',
            languageId: 'java',
            available: true,
          },
          {
            kind: 'archive',
            label: 'JDK B',
            path: '/jdk-b/lib/src.zip',
            languageId: 'java',
            available: true,
          },
        ]),
      },
    ]);
    const plan = planExternalLocate(
      {
        kind: 'external-archive',
        archivePath: '/jdk-b/lib/src.zip',
        entryPath,
        languageId: 'java',
      },
      model,
    );
    expect(plan?.leafId).toBe(`extlib:archive:/jdk-b/lib/src.zip:${entryPath}`);
    expect(plan?.leafId).not.toContain('/jdk-a/');
  });

  it('external-archive：归档路径不在任何注册根下 → null', () => {
    expect(
      planExternalLocate(
        {
          kind: 'external-archive',
          archivePath: '/jdk/lib/src.zip',
          entryPath: 'java.base/java/lang/String.java',
          languageId: 'java',
        },
        goModel,
      ),
    ).toBeNull();
  });
});
