import type { ProjectTabs, TabData } from '@/shared/types';
import type { FileContent } from '@/shared/types/file';
import type {
  AgentChatTabData,
  BrowserTabData,
  DiffTabData,
  FileTabData,
  HtmlPreviewTabData,
  PRDetailTabData,
  TeamBoardTabData,
  TerminalTabData,
} from '@/shared/types/tab';

import type { MergeRule } from './types';

/**
 * 每类 tab data 的**字段表** —— 新增字段只改这里。
 *
 * 为什么用 `Record<Exclude<keyof X, 'kind'>, MergeRule>` 而不是数组：漏登记的症状是
 * **静默 no-op**（`updateTab` 看起来成功、读回来还是旧值），而漏登记一个字段的数组是
 * 合法的 TypeScript，编译器一声不响。写成 `Record<…>` 之后，类型会强制这张表描述**整个**
 * data 形状 —— 「加字段忘登记」从运行时缺陷变成编译错误。
 */
const TERMINAL_DATA_FIELDS: Record<Exclude<keyof TerminalTabData, 'kind'>, MergeRule> = {
  agentId: 'keep',
  ptySessionId: 'keep',
  taskCommand: 'keep',
  taskConfigId: 'keep',
  rebuildKey: 'keep',
  // 一次性消费：`handleSessionCreated` 会显式传 `undefined` 把它清掉。
  // 留着它的话，PTY 重挂载 / 缓存失效会拿同一个 from 再 adopt 一次，
  // 侧栏就多出一条同名的重复会话。
  resumeFromSessionId: 'clear',
  attachSessionId: 'keep',
  // 一次性消费：TUI 起来后由 `TerminalViewBase` 打出这段文本并清空。留着它会让 tab
  // 重挂载时把同一条指令再发一次（对话里就是一条重复指令）。
  initialPrompt: 'clear',
};

const FILE_DATA_FIELDS: Record<Exclude<keyof FileTabData, 'kind'>, MergeRule> = {
  // 必填内容 / 身份字段：undefined 读作「这次不更新」。
  filePath: 'keep',
  fileName: 'keep',
  content: 'keep',
  isDirty: 'keep',
  savedContent: 'keep',
  contentRevision: 'keep',
  // 可选元数据：显式 undefined 也是写入（清除语义）。
  externallyModified: 'clear',
  initialPreviewMode: 'clear',
  isUntitled: 'clear',
  untitledName: 'clear',
  readOnly: 'clear',
  origin: 'clear',
  virtualUri: 'clear',
  externalArchive: 'clear',
};

const DIFF_DATA_FIELDS: Record<Exclude<keyof DiffTabData, 'kind'>, MergeRule> = {
  filePath: 'keep',
  fileName: 'keep',
  diffSource: 'keep',
  initialMode: 'keep',
  combined: 'keep',
  combinedFiles: 'keep',
  scrollToPath: 'keep',
};

const AGENT_CHAT_DATA_FIELDS: Record<Exclude<keyof AgentChatTabData, 'kind'>, MergeRule> = {
  agentId: 'clear',
  sessionId: 'clear',
  modelId: 'clear',
  resumeConversationId: 'clear',
  resumeNativeSessionId: 'clear',
  // 持久来源：恢复成功后仍要保留（否则侧栏重复开页 / 删除认不出活会话）。
  conversationId: 'keep',
  sourceSessionId: 'keep',
  composerDoc: 'clear',
  pendingPrompt: 'clear',
  // 队列项全部消费 / 删除后写 `undefined`：留空数组会让 tab data 带上一个
  // 无意义字段，也让「有没有队列」这件事有两个表示。
  queuedPrompts: 'clear',
};

const PR_DETAIL_DATA_FIELDS: Record<Exclude<keyof PRDetailTabData, 'kind'>, MergeRule> = {
  projectId: 'keep',
  prNumber: 'keep',
  prTitle: 'keep',
  prState: 'keep',
  prBody: 'keep',
  prAuthor: 'keep',
  prCreatedAt: 'keep',
  prUrl: 'keep',
  prHeadRef: 'keep',
  prBaseRef: 'keep',
  comments: 'ignore',
};

const BROWSER_DATA_FIELDS: Record<Exclude<keyof BrowserTabData, 'kind'>, MergeRule> = {
  url: 'clear',
  favicon: 'clear',
};

const TEAM_BOARD_DATA_FIELDS: Record<Exclude<keyof TeamBoardTabData, 'kind'>, MergeRule> = {
  teamId: 'ignore',
  teamName: 'keep',
  view: 'clear',
};

/**
 * 按字段表合并；表内一个字段都没出现 ⇒ 不是本 kind 的 partial，**原样返回**（同一引用，
 * 调用方据此避免无意义的 re-render）。
 */
export function mergeByFields<T extends { kind: string }>(
  data: T,
  partial: Record<string, unknown>,
  fields: Record<Exclude<keyof T, 'kind'>, MergeRule>,
): T {
  const keys = Object.keys(fields) as Exclude<keyof T, 'kind'>[];
  if (!keys.some((key) => fields[key] !== 'ignore' && key in partial)) return data;
  const next = { ...data } as Record<string, unknown>;
  for (const key of keys) {
    const rule = fields[key];
    if (rule === 'ignore' || !(key in partial)) continue;
    const value = partial[key as string];
    // `keep`：`undefined` 表示「这次不更新」；`clear`：`undefined` 本身就是写入。
    if (rule === 'keep' && value === undefined) continue;
    next[key as string] = value;
  }
  return next as T;
}

/**
 * 外部写入的 file 内容 = revision + 1（C2）。
 *
 * 判定只看 partial 是否携带 `content`：不带 content 的写入（标题、预览模式）不递增。
 * 同时带 `isDirty: false` 的写入（打开 / 重载）把新内容设为已保存基线；保存成功走
 * `commitSavedContent`，不经这里。
 */
export function bumpFileRevision(prev: TabData, next: TabData, partial: Partial<TabData>): TabData {
  if (prev.kind !== 'file' || next.kind !== 'file') return next;
  const p = partial as Record<string, unknown>;
  if (!('content' in p) || p.content === undefined) return next;
  const nextContent = p.content as FileContent;
  // 内容未变（只改标记的调用顺带传了同一份内容）不算外部写入：
  // 否则已挂载编辑器会把自己的内容重复推一遍。
  if (prev.content.content === nextContent.content && p.isDirty !== false) return next;
  return {
    ...next,
    contentRevision: (prev.contentRevision ?? 0) + 1,
    savedContent: p.isDirty === false ? nextContent.content : next.savedContent,
  };
}

/** 把某个 file tab 的 data 替换掉，保持其它 tab 引用不变。 */
export function replaceFileData(
  state: { tabs: Record<string, ProjectTabs> },
  projectId: string,
  existing: ProjectTabs,
  tabId: string,
  data: FileTabData,
): { tabs: Record<string, ProjectTabs> } {
  return {
    tabs: {
      ...state.tabs,
      [projectId]: {
        ...existing,
        tabs: existing.tabs.map((t) => (t.id === tabId ? { ...t, data } : t)),
      },
    },
  };
}

export function mergeTabData(data: TabData, partial: Partial<TabData>): TabData {
  if (partial.kind !== undefined && partial.kind !== data.kind) {
    return data;
  }

  switch (data.kind) {
    case 'terminal': {
      return mergeByFields(
        data as TerminalTabData,
        partial as Record<string, unknown>,
        TERMINAL_DATA_FIELDS,
      );
    }
    case 'file': {
      return mergeByFields(
        data as FileTabData,
        partial as Record<string, unknown>,
        FILE_DATA_FIELDS,
      );
    }
    case 'diff': {
      return mergeByFields(
        data as DiffTabData,
        partial as Record<string, unknown>,
        DIFF_DATA_FIELDS,
      );
    }
    case 'html-preview': {
      const p = partial as Record<string, unknown>;
      if (!('filePath' in p)) return data;
      const d = data as HtmlPreviewTabData;
      return {
        kind: 'html-preview' as const,
        filePath: p.filePath !== undefined ? (p.filePath as string) : d.filePath,
        fileName: p.fileName !== undefined ? (p.fileName as string) : d.fileName,
      };
    }
    case 'conversation': {
      return data;
    }
    case 'prDetail': {
      return mergeByFields(
        data as PRDetailTabData,
        partial as Record<string, unknown>,
        PR_DETAIL_DATA_FIELDS,
      );
    }
    case 'browser': {
      return mergeByFields(
        data as BrowserTabData,
        partial as Record<string, unknown>,
        BROWSER_DATA_FIELDS,
      );
    }
    case 'team-board': {
      // `teamId` 是 tab 的**地址**（建 tab 时写一次，永不更新）；`teamName` 只是**显示名**
      // （用户改名后 tab 标题必须跟上，见 `app/dock/wrappers/teamRenameTabs.ts`）；
      // `view` 是导航态，唯一写入点是中央 tab 头部按钮。
      return mergeByFields(
        data as TeamBoardTabData,
        partial as Record<string, unknown>,
        TEAM_BOARD_DATA_FIELDS,
      );
    }
    case 'agent-chat': {
      // 逐字段规则见 `AGENT_CHAT_DATA_FIELDS`：显式 `undefined` 是**清除**语义，
      // 与 terminal 的 `keep` 相反（切 agent 丢模型、恢复标记一次性消费）。
      return mergeByFields(
        data as AgentChatTabData,
        partial as Record<string, unknown>,
        AGENT_CHAT_DATA_FIELDS,
      );
    }
    default:
      return data;
  }
}
