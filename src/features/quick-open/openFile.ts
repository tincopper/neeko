/**
 * Open a file in the editor (shared by Goto File / Recent / search / history).
 *
 * 输入可能是**单元根相对路径**（quick-open 索引按当前视图单元的 `readDirTree` 读取 ——
 * worktree 激活时即 worktree 根相对），也可能是**已规范的身份**
 * （最近文件列表存的就是 tab 身份：`dap-source:` 虚拟源码 / `jdt:` / JDK 缓存路径）。
 * 两者都由身份所有者归一（`sourceIdentityOf`），**不得**用 `canonicalFsPath` ——
 * 它会把非文件路径当相对路径拼上根，产出伪身份并开出重复 tab。
 *
 * 身份归一基准与读取地址**同源**：都取自同一个 `activeWorkspaceSession` 值 ——
 * 基准若用项目根而读取用 worktree 根，后端 `InProject` containment 会拒绝
 * （worktree 激活时 quick-open 静默打不开任何文件）。
 */
import { readExternalFileContent, readFileContent } from '@/features/file/api/fileApi';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { ExternalArchiveLocator, FileOrigin, Tab } from '@/shared/types';
import { getLanguageExtension } from '@/shared/utils/codemirror';
import { canonicalFsPath, sourceIdentityOf } from '@/shared/utils/fileRef';
import { createFileTabId, findFileTabByPath } from '@/shared/utils/fileTabIdentity';
import { getFileName } from '@/shared/utils/fileTree';
import { ProjectId, WorkspaceSession } from '@/shared/utils/workspaceRef';

import { useRecentFilesStore } from './store/recentFilesStore';

export async function openProjectFile(opts: {
  projectId: ProjectId;
  filePath: string;
  line?: number;
  column?: number;
  /** When set, overrides the default preview mode (e.g. force source for newly created files). */
  defaultPreviewMode?: 'preview' | 'source';
}): Promise<void> {
  const { projectId, filePath: rawPath } = opts;
  const line = Math.max(1, opts.line ?? 1);
  const col = Math.max(0, opts.column ?? 0);

  const projectPath =
    useProjectStore.getState().projects.find((p) => p.id === projectId)?.path ?? '';
  // 一次捕获当前视图单元的值：身份基准、组键、读取地址全部由它派生（零重取、零解析）。
  const workspace = activeWorkspaceSession(projectId);
  // 单元根（≡ Rust `WorkspaceRef::root()`）：身份基准、读取地址、FileRef 归一同一基准。
  const root = workspace.worktreePath ?? projectPath;
  const filePath = sourceIdentityOf(root, rawPath);
  const tabKey = WorkspaceSession.of(projectId, workspace.worktreePath ?? null).key;
  const store = useEditorStore.getState();
  // 去重判据 = FileRef 身份（相对/绝对/虚拟身份都收敛），不是路径编码的 tab id。
  const space = store.tabs[tabKey];
  const existing = space ? findFileTabByPath(space.tabs, root, filePath) : undefined;

  useRecentFilesStore.getState().record(projectId, filePath);

  if (existing) {
    store.setNavigateGoal({ tabKey, tabId: existing.id, line, col });
    store.activateTab(tabKey, existing.id);
    return;
  }

  // 语言扩展就绪屏障：await（与 runner/sourceTab 停点打开同款；in-flight 去重 +
  // 缓存命中即时返回）—— 扩展就绪后 tab 才挂载，CodeMirror 只配置一次，消灭
  // 「兑现后 reconfigure 重排」。quick-open 语义为 last-write-wins，屏障后不做许可复检。
  await getLanguageExtension(filePath);
  const content = await readFileContent(workspace, filePath);
  const tabId = createFileTabId();
  const newTab: Tab = {
    id: tabId,
    scope: { kind: 'workspace', session: workspace },
    title: getFileName(filePath),
    data: {
      kind: 'file',
      filePath,
      fileName: getFileName(filePath),
      content,
      isDirty: false,
      initialPreviewMode: opts.defaultPreviewMode,
    },
  };
  store.setNavigateGoal({ tabKey, tabId, line, col });
  store.addTab(newTab);
}

/**
 * 打开工作区外的只读文件（Console/Debug 外部路径跳转，VS Code 式只读 tab）。
 *
 * 身份/键空间/已开 tab 复用与 [`openProjectFile`] 同源（`sourceIdentityOf` + `findFileTabByPath`），
 * 差异仅在内容通道（`readExternalFileContent` 只读，绝对路径，目标环境由 WorkspaceSession 解析）
 * 与 `readOnly: true`（不可编辑、不进入保存流程）。
 */
export async function openExternalReadOnlyFile(opts: {
  projectId: ProjectId;
  filePath: string;
  line?: number;
  column?: number;
  /** 外部文件来源标识（仅展示：页签徽标 / 头部 chip；缺省不显示）。 */
  origin?: FileOrigin;
  /**
   * LSP 虚拟文档 URI（如 jdtls 的 `jdt://...` 类文件）。存在时取代 `file://` 文档地址，
   * 使该 tab 可继续 LSP 导航；缺省 = 无虚拟 URI（rawless `jdt:/` 展示页）。
   */
  virtualUri?: string;
  /** 归档源码定位地址（External Libraries 树定位用；仅归档叶子有）。 */
  externalArchive?: ExternalArchiveLocator;
}): Promise<void> {
  const { projectId, filePath: rawPath } = opts;
  const line = Math.max(1, opts.line ?? 1);
  const col = Math.max(0, opts.column ?? 0);

  const projectPath =
    useProjectStore.getState().projects.find((p) => p.id === projectId)?.path ?? '';
  const workspace = activeWorkspaceSession(projectId);
  const root = workspace.worktreePath ?? projectPath;
  // tab 身份走身份所有者（jdt 缓存路径会归为 jdt:/… 虚拟身份，与断点/停点同一身份）；
  // 读取地址必须是真实绝对路径（后端只接受绝对文件路径，不认 jdt:/ 身份串）。
  const filePath = sourceIdentityOf(root, rawPath);
  const absolutePath = canonicalFsPath(root, rawPath);
  const tabKey = WorkspaceSession.of(projectId, workspace.worktreePath ?? null).key;
  const store = useEditorStore.getState();
  const space = store.tabs[tabKey];
  const existing = space ? findFileTabByPath(space.tabs, root, filePath) : undefined;

  if (existing) {
    // 已有 tab 且本次解析出虚拟 URI / 归档定位地址而它还没有：只补写缺失字段
    // （不替换内容、不递增 content revision），避免重复打开后仍停留在 rawless 展示页。
    if (existing.data.kind === 'file') {
      const patch: {
        virtualUri?: string;
        externalArchive?: ExternalArchiveLocator;
      } = {};
      if (opts.virtualUri && !existing.data.virtualUri) patch.virtualUri = opts.virtualUri;
      if (opts.externalArchive && !existing.data.externalArchive) {
        patch.externalArchive = opts.externalArchive;
      }
      if (patch.virtualUri || patch.externalArchive) {
        store.updateTab(tabKey, existing.id, { kind: 'file', ...patch });
      }
    }
    store.setNavigateGoal({ tabKey, tabId: existing.id, line, col });
    store.activateTab(tabKey, existing.id);
    return;
  }

  await getLanguageExtension(filePath);
  const content = await readExternalFileContent(workspace, absolutePath);
  const tabId = createFileTabId();
  const newTab: Tab = {
    id: tabId,
    scope: { kind: 'workspace', session: workspace },
    title: getFileName(filePath),
    data: {
      kind: 'file',
      filePath,
      fileName: getFileName(filePath),
      content,
      isDirty: false,
      readOnly: true,
      origin: opts.origin,
      virtualUri: opts.virtualUri,
      externalArchive: opts.externalArchive,
    },
  };
  store.setNavigateGoal({ tabKey, tabId, line, col });
  store.addTab(newTab);
}
