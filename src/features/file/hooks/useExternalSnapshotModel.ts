/**
 * 外部根快照 → 树模型（子任务 4）：加载、按语言重探、模型派生。
 *
 * 从 `useExternalLibrariesTree` 抽出（该 hook 已到行数 ratchet）：本 hook 只负责
 * 「快照数据 → 模型」，展开态 / 子项缓存 / 选择态归消费方 —— 因此重探刷新根表时
 * 消费方的展开态与已加载子项**不受影响**（重探不该让面板整体折叠）。
 *
 * **切换项目不串数据**：模型状态带**输入键**（项目根 + 语言集合），键不匹配时派生为空。
 * 若改成「在 effect 里 setModel(EMPTY)」，新项目快照到达前会继续渲染旧项目的 External
 * Libraries（切项目时旧库树闪现在新项目里）。键派生让陈旧数据**不可表示**。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { LspExternalRootSnapshotDto } from '@/features/lsp/api/lspApiTypes';
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';

import {
  buildExternalTreeModel,
  EMPTY_EXTERNAL_TREE_MODEL,
  type ExternalTreeModel,
} from '../utils/externalLibraryTree';

/** 模型状态：带上产生它的输入键，消费侧据此判定是否陈旧。 */
interface ModelState {
  key: string;
  model: ExternalTreeModel;
}

/** 输入键：项目根路径 + 语言集合（两者任一变化都必须换模型）。 */
function inputKey(projectPath: string | null, languagesKey: string): string {
  return `${projectPath ?? ''}\u0000${languagesKey}`;
}

export interface UseExternalSnapshotModelParams {
  /** 项目根路径（快照分桶键，与后端 LSP 会话键同源）。 */
  projectPath: string | null;
  /** 语言集合（逗号分隔的稳定键；空 = 无语言，不渲染 External Libraries）。 */
  languagesKey: string;
}

export interface ExternalSnapshotModel {
  model: ExternalTreeModel;
  /** 重探指定语言（force），只替换命中的语言，其余原样保留。 */
  rescanLanguages: (languageIds: string[]) => Promise<void>;
  /** 重探全部已加载语言。 */
  rescanAll: () => Promise<void>;
}

export function useExternalSnapshotModel({
  projectPath,
  languagesKey,
}: UseExternalSnapshotModelParams): ExternalSnapshotModel {
  const key = inputKey(projectPath, languagesKey);
  const [state, setState] = useState<ModelState>({
    key: '',
    model: EMPTY_EXTERNAL_TREE_MODEL,
  });
  /** 已加载快照（按语言）—— 与产生它的输入键绑定，避免跨项目合并。 */
  const snapshotsRef = useRef<{ key: string; byLanguage: Map<string, LspExternalRootSnapshotDto> }>(
    {
      key: '',
      byLanguage: new Map(),
    },
  );

  // 派生：键不匹配（项目/语言刚变、快照还没到）→ 空模型，绝不渲染上一个项目的库树。
  const model = state.key === key ? state.model : EMPTY_EXTERNAL_TREE_MODEL;

  useEffect(() => {
    const requestKey = key;
    if (!projectPath || !languagesKey) {
      snapshotsRef.current = { key: requestKey, byLanguage: new Map() };
      return;
    }
    let cancelled = false;
    const lids = languagesKey.split(',');
    void (async () => {
      const byLanguage = new Map<string, LspExternalRootSnapshotDto>();
      for (const lid of lids) {
        const snapshot = await useExternalRootsStore.getState().ensure(projectPath, lid);
        if (snapshot) byLanguage.set(lid, snapshot);
      }
      // 陈旧响应直接丢弃（项目/语言已变）—— 键匹配也会挡住，这里只是不写无用的 state。
      if (cancelled) return;
      snapshotsRef.current = { key: requestKey, byLanguage };
      const loaded = [...byLanguage.entries()].map(([languageId, snapshot]) => ({
        languageId,
        snapshot,
      }));
      setState({ key: requestKey, model: buildExternalTreeModel(loaded) });
    })();
    return () => {
      cancelled = true;
    };
  }, [key, projectPath, languagesKey]);

  const rescanLanguages = useCallback(
    async (languageIds: string[]) => {
      if (!projectPath || languageIds.length === 0) return;
      const rescanned = new Map<string, LspExternalRootSnapshotDto>();
      for (const lid of languageIds) {
        const snapshot = await useExternalRootsStore.getState().refresh(projectPath, lid);
        if (snapshot) rescanned.set(lid, snapshot);
      }
      if (rescanned.size === 0) return;
      // 只替换重探成功的语言，其余语言原样保留（部分失败不该抹掉别家）。
      // 快照表若属于**别的输入键**（项目已切换），从空表开始，绝不把旧项目根并进来。
      const requestKey = inputKey(projectPath, languagesKey);
      const base =
        snapshotsRef.current.key === requestKey ? snapshotsRef.current.byLanguage : new Map();
      const next = new Map(base);
      for (const [lid, snapshot] of rescanned) next.set(lid, snapshot);
      snapshotsRef.current = { key: requestKey, byLanguage: next };
      const loaded = [...next.entries()].map(([languageId, snapshot]) => ({
        languageId,
        snapshot,
      }));
      setState({ key: requestKey, model: buildExternalTreeModel(loaded) });
    },
    [projectPath, languagesKey],
  );

  const rescanAll = useCallback(async () => {
    await rescanLanguages(languagesKey ? languagesKey.split(',') : []);
  }, [rescanLanguages, languagesKey]);

  return { model, rescanLanguages, rescanAll };
}
