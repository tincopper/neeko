/**
 * Local 工作项的 IPC 薄封装（唯一入口）。
 *
 * 每个函数对应一条 Rust 命令，除此之外什么都做：不做校验、不补默认值、
 * 不改错误形状。校验与默认值都在 `work_items/manager.rs` —— 在这里重写一份
 * 就等于给同一条规则造出第二个判据。
 */
import { invoke } from '@tauri-apps/api/core';

import type {
  CreateWorkItemParams,
  DispatchWorkItemToTeamParams,
  RecordWorkItemRunParams,
  StagePlan,
  TeamRunRefreshResult,
  UpdateWorkItemParams,
  WorkItem,
  WorkItemRun,
  WorkItemTeamDispatchResult,
} from '../types';

/** 阶段轨定义（后端的 `StagePlan::default()`）。 */
export function getStagePlan(): Promise<StagePlan> {
  return invoke<StagePlan>('work_item_stage_plan');
}

export function listWorkItems(projectId: string): Promise<WorkItem[]> {
  return invoke<WorkItem[]>('work_item_list', { projectId });
}

export function createWorkItem(params: CreateWorkItemParams): Promise<WorkItem> {
  return invoke<WorkItem>('work_item_create', {
    projectId: params.projectId,
    title: params.title,
    body: params.body,
    stage: params.stage,
    priority: params.priority,
    labels: params.labels,
    assignee: params.assignee,
  });
}

export function updateWorkItem(params: UpdateWorkItemParams): Promise<WorkItem> {
  return invoke<WorkItem>('work_item_update', {
    id: params.id,
    title: params.title,
    body: params.body,
    priority: params.priority,
    labels: params.labels,
    assignee: params.assignee,
  });
}

/** 流转到 `to`；后端拒绝非法流转（含跨阶段），错误文案带可选项。 */
export function transitionWorkItem(id: string, to: string): Promise<WorkItem> {
  return invoke<WorkItem>('work_item_transition', { id, to });
}

export function deleteWorkItem(id: string): Promise<void> {
  return invoke<void>('work_item_delete', { id });
}

/** 执行记录（按 `createdAt` 倒序）。 */
export function listWorkItemRuns(workItemId: string): Promise<WorkItemRun[]> {
  return invoke<WorkItemRun[]>('work_item_run_list', { workItemId });
}

/**
 * 记一条执行记录（`run-single` 写完终端后调）。
 *
 * 线上键是扁平 camelCase；**执行状态那个参数叫 `runState`**（Rust 侧别名 `run_state`），
 * 因为 `state` 已经被 `tauri::State<AppStateWrapper>` 占用。
 *
 * 后端只接受 `mode = 'single'` + `refKind = 'session'`（`team` / `flow` 还没有写入方），
 * 其余组合一律 `InvalidInput` —— 所以这里不做前置判断，拒绕的理由由后端一句话说完。
 */
export function recordWorkItemRun(params: RecordWorkItemRunParams): Promise<WorkItemRun> {
  return invoke<WorkItemRun>('work_item_run_record', {
    workItemId: params.workItemId,
    mode: params.mode,
    refKind: params.refKind,
    refId: params.refId,
    refSub: params.refSub,
    runState: params.runState,
    label: params.label,
  });
}

/**
 * 把一个 Local 工作项派给**新团队**（`work_item_team_dispatch`）。
 *
 * 这一条命令做完五件事：校验工作项归属 → 建队 → 起队长 → 把 `initialPrompt` 交给队长 →
 * 记一条 `mode = team` 的执行记录。拆成五条 IPC 会让「团队已经起来了」与「hub 还不知道」
 * 之间的窗口变成一个前端状态机（而它必然漏掉某条失败路径）。
 *
 * 返回里可能同时有 `teamId` 与 `warning`：那是**部分成功**（团队在跑、上下文没投进去，
 * 或记录没写上）。调用方必须两样都呈现，不能只看 `run` 是否存在。
 */
export function dispatchWorkItemToTeam(
  params: DispatchWorkItemToTeamParams,
): Promise<WorkItemTeamDispatchResult> {
  return invoke<WorkItemTeamDispatchResult>('work_item_team_dispatch', {
    workItemId: params.workItemId,
    projectId: params.projectId,
    agentId: params.agentId,
    projectPath: params.projectPath,
    workspaceWorktree: params.workspaceWorktree ?? null,
    teamName: params.teamName ?? null,
    initialPrompt: params.initialPrompt,
  });
}

/**
 * 把执行域的**实时**状态写回一条执行记录的快照（`work_item_run_refresh`）。
 *
 * 只允许跑 `single` 记录的 settle：前端是唯一知道「这条 run 的 tab 对应哪个 PTY 会话」的
 * 一方（tab 的 `data.ptySessionId`），后端没有这份映射，也不该为它再养一份镜像。
 * 阶段机仍在后端：这里只报事实，不判定该不该流转。
 *
 * `runState` 是执行域给的终态（`done` / `failed`），只有「快照首次进终态」那一次会驱动
 * 阶段机，重复报告不会反复推进。
 */
export function refreshWorkItemRun(
  runId: string,
  runState: string,
  label: string,
): Promise<WorkItemRun> {
  return invoke<WorkItemRun>('work_item_run_refresh', { runId, runState, label });
}

/**
 * 刷新一条 team 执行记录：向团队域读任务计数，投影成快照，顺便带回团队地址。
 *
 * **不轮询**（design §4.6）：只在「打开详情」与「手动刷新」两个瞬间调。`single` 记录
 * 会被后端拒绝（那条的指针是终端 tab，向团队域提问只会得到「查无此队」）。
 */
export function refreshWorkItemTeamRun(runId: string): Promise<TeamRunRefreshResult> {
  return invoke<TeamRunRefreshResult>('work_item_team_refresh', { runId });
}
