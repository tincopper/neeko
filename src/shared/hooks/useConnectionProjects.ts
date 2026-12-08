import { useCallback, useState } from 'react';

import { dropProjectsFromStore, useProjectStore } from '@/shared/store/projectStore';
import type { ConnectionProjectInput, Project } from '@/shared/types';
import { projectsOfConnection } from '@/shared/utils/connectionIdentity';
import type { ProjectId } from '@/shared/utils/workspaceRef';

// eslint-disable-next-line import/no-restricted-paths -- shared hook depends on the project API (single existence entry point)
import { addConnectionProject, removeProject } from '../../features/project/api/projectApi';
import {
  destroyTerminalsForProject,
  // eslint-disable-next-line import/no-restricted-paths -- shared hook depends on terminal cache for cleanup
} from '../../features/terminal/components/terminalCache';

export type SaveSessionFn = (...args: unknown[]) => Promise<void>;
export type ProjectEnvironmentKind = 'wsl' | 'remote';
/** @deprecated 旧名，保留以兼容既有导入；语义是「连接类型」而非 `ProjectEnvironment`。 */
export type ProjectEnvironment = ProjectEnvironmentKind;

interface UseConnectionProjectsParams {
  environment: ProjectEnvironmentKind;
  saveSession: SaveSessionFn;
  /** 删除连接分组前的二次确认（D2）。注入而不是内建，便于测试与替换文案。 */
  confirmRemoval?: (message: string) => Promise<boolean>;
}

/**
 * 统一项目 CRUD hook —— 替代 useWslProjects / useRemoteProjects。
 *
 * **存在性只有一条链**：`add_connection_project`（后端 `project_manager`）→ 追加
 * `projectStore.projects`（投影）→ `saveSession()`（落盘由后端按 project_manager 重建）。
 * 前端不构造项目对象，失败时不写任何 UI 状态。
 *
 * **没有连接条目**：`connectionStore` 已删除。分组键由 `projectStore.projects` 派生
 * （见 `groupProjects`），凭据只住在 `environment.auth`。本 hook 因此只剩「瞬时 UI 态」
 * （对话框开关、openSessions）与两条命令调用。
 */
export function useConnectionProjects({
  environment,
  saveSession,
  confirmRemoval,
}: UseConnectionProjectsParams) {
  const isWsl = environment === 'wsl';

  // ── Local state（只剩瞬时 UI 态）──────────────────────────────────────────

  const [openSessions, setOpenSessions] = useState<Set<string>>(new Set());
  const [dialogOpen, setDialogOpen] = useState(false);
  const [addToEntryId, setAddToEntryId] = useState<string | null>(null);

  // ── Project add（唯一存在性入口）─────────────────────────────────────────

  const handleEntryAdd = useCallback(
    async (input: ConnectionProjectInput): Promise<Project> => {
      // ① 后端建立存在性（失败即抛 —— 调用方不写任何 UI 状态）
      const project = await addConnectionProject(input);
      // ② 前端只做投影
      useProjectStore.setState((state) => ({ projects: [...state.projects, project] }));
      // ③ 落盘（后端按 project_manager 重建会话，凭据按 remember_credentials 降级）
      await saveSession();
      return project;
    },
    [saveSession],
  );

  // ── Close project ────────────────────────────────────────────────────────

  const handleCloseProject = useCallback((_entryId: string, projectId: ProjectId) => {
    destroyTerminalsForProject(projectId);
    const activeId = useProjectStore.getState().activeProjectId;
    if (activeId === projectId) {
      useProjectStore.setState({ activeProjectId: null, activeProject: null });
    }
    setOpenSessions((prev) => {
      const n = new Set(prev);
      n.delete(projectId);
      return n;
    });
  }, []);

  // ── Remove project ───────────────────────────────────────────────────────

  const handleRemoveProject = useCallback(
    async (_entryId: string, projectId: ProjectId) => {
      destroyTerminalsForProject(projectId);
      setOpenSessions((prev) => {
        const n = new Set(prev);
        n.delete(projectId);
        return n;
      });

      try {
        // 后端是唯一真相：先删它，再动投影（反过来会留下「前端没了、后端还在」的半态）
        await removeProject(projectId);
      } catch (error) {
        console.error(`[${isWsl ? 'WSL' : 'SSH'}] Failed to remove project:`, error);
        return;
      }

      dropProjectsFromStore([projectId]);
      await saveSession();
    },
    [isWsl, saveSession],
  );

  // ── Remove entry（= 删除该连接下的全部项目，D2：二次确认）────────────────

  const handleRemoveEntry = useCallback(
    async (entryId: string) => {
      const doomed = projectsOfConnection(useProjectStore.getState().projects, entryId);
      if (doomed.length === 0) return;

      // D2：删除服务器分组 = 删除其下全部项目，必须先让用户看到范围。
      if (confirmRemoval) {
        const label = isWsl ? 'distribution' : 'server';
        const accepted = await confirmRemoval(
          `Remove this ${label}? ${doomed.length} project${doomed.length > 1 ? 's' : ''} under it will also be removed.`,
        );
        if (!accepted) return;
      }

      const removed: ProjectId[] = [];
      for (const project of doomed) {
        destroyTerminalsForProject(project.id);
        setOpenSessions((prev) => {
          const next = new Set(prev);
          next.delete(project.id);
          return next;
        });
        try {
          await removeProject(project.id);
        } catch (error) {
          console.error(`[${isWsl ? 'WSL' : 'SSH'}] Failed to remove project:`, error);
          // 半途失败：已删掉的从投影摘掉，剩下的保持可见（不静默谎报「全删了」）
          dropProjectsFromStore(removed);
          return;
        }
        removed.push(project.id);
      }

      dropProjectsFromStore(removed);
      await saveSession();
    },
    [confirmRemoval, isWsl, saveSession],
  );

  // ── Add project (opening dialog) ─────────────────────────────────────────

  const handleAddProject = useCallback((entryId: string) => {
    setAddToEntryId(entryId);
    setDialogOpen(true);
  }, []);

  const handleDialogClose = useCallback(() => {
    setDialogOpen(false);
    setAddToEntryId(null);
  }, []);

  // ── Drag end ─────────────────────────────────────────────────────────────

  const handleDragEnd = useCallback(
    (_entryId: string, draggedId: string, targetId: string) => {
      if (draggedId === targetId) return;

      const projects = useProjectStore.getState().projects;
      const draggedIndex = projects.findIndex((p) => p.id === draggedId);
      const targetIndex = projects.findIndex((p) => p.id === targetId);
      if (draggedIndex < 0 || targetIndex < 0) return;

      const reordered = [...projects];
      const [dragged] = reordered.splice(draggedIndex, 1);
      reordered.splice(targetIndex, 0, dragged);
      useProjectStore.setState({ projects: reordered });

      // 顺序的唯一持久化载体是 `reorder_projects`（后端 project_manager）；
      // 这里只同步投影，落盘由 saveSession 重建会话完成。
      saveSession().catch((e: unknown) =>
        console.error(`[${isWsl ? 'WSL' : 'SSH'}] Failed to persist project order:`, e),
      );
    },
    [isWsl, saveSession],
  );

  // ── Return ───────────────────────────────────────────────────────────────

  return {
    openSessions,
    setOpenSessions,
    dialogOpen,
    setDialogOpen,
    addToEntryId,
    handleEntryAdd,
    handleCloseProject,
    handleRemoveProject,
    handleRemoveEntry,
    handleAddProject,
    handleDialogClose,
    handleDragEnd,
  };
}
