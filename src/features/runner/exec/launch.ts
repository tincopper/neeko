/**
 * Run/Debug 动作入口：**表驱动**每语言前置（`languages/registry`）+ 任务会话编排。
 *
 * - Run：语言模块算完**计划**（探测 / 预检 / 环境 / 命令 → `RunPlan`）→
 *   `taskStore.runTask` 进 Task Console；onExit 后按结果通道解析回填 gutter。
 * - Debug：能力声明放行（`capabilities.debug`）→ 语言模块的 `planDebug`
 *   （native：无头构建 → 产物解析 → lldb/dlv；attach：Java jdwp）。
 *
 * 本模块**不含任何语言的**前置与命令细节，也不持有语言专属的中间产物（旧 `RunPreparation` /
 * `RunContext` 已随方案 B 消失）：语言差异全在 `languages/<lang>/`。
 *
 * IO 经 `langIo` 注入给语言模块（生产实现；单测可注入 fake）。
 */
import { useDebugStore } from '@/features/runner/store/debugStore';
import { useTaskStore } from '@/shared/store/taskStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import type { DebugRunRecipe } from '../debug/contracts';
import { targetOfRef } from '../debug/mapping';
import { registerNativeRecipeReplayer } from '../debug/replay';
import { capabilitiesFor, runnerFor } from '../languages';
import type { LanguageOverlay } from '../languages/contract';
import { langIo } from '../languages/io';
import { targetLang, type RunTarget } from '../runTarget';
import { isProjectLaunchBusy, waitForNoLiveSubmission } from '../store/debug/sessionSelectors';
import { useTestResultsStore } from '../store/testResults';
import type { MainEntry, TestCaseInfo } from '../syntax/contract';

import { MAX_CAPTURED_OUTPUT_CHARS, runCwdOf, type TestActionContext } from './context';
import { failDebugSession } from './debugConsole';
import { finalizeRunResults } from './results';

// Native recipe replay re-enters this module's debug chain (rebuilt artifact).
// Registered here because `languages/` transitively imports this module.
registerNativeRecipeReplayer('rust', replayNativeRecipe);
registerNativeRecipeReplayer('go', replayNativeRecipe);

function replayNativeRecipe(recipe: Extract<DebugRunRecipe, { kind: 'native' }>): Promise<void> {
  const target = targetOfRef(recipe.request.target);
  const runner = runnerFor(targetLang(target));
  if (!runner.planDebug) return Promise.resolve();
  return runner.planDebug({
    ctx: {
      projectId: recipe.request.projectId,
      filePath: recipe.request.filePath,
      projectPath: recipe.request.projectPath,
      workspace: WorkspaceSession.of(recipe.request.projectId, recipe.request.worktreePath),
    },
    target,
    io: langIo,
    submissionKey: recipe.request.submissionKey,
  });
}

/**
 * 直跑用例命令，输出进 Task Console；结果流回填 gutter 状态。
 * 语言特有前置（Java 模块根/launcher/编译预检、Rust 清单、Go 包目录）由语言模块的计划提供。
 */
async function launchRun(
  testCase: TestCaseInfo,
  ctx: TestActionContext,
  runRoot: string,
  lsp: LanguageOverlay | null,
): Promise<void> {
  const plan = await runnerFor(testCase.lang).planTestRun({
    ctx,
    testCase,
    runRoot,
    overlay: lsp ?? undefined,
    io: langIo,
  });
  if (ctx.workspace && activeWorkspaceSession(ctx.projectId).key !== ctx.workspace.key) {
    useTestResultsStore.getState().invalidateFile(ctx.projectId, ctx.filePath);
    return;
  }
  if (!plan) {
    // 阻断（语言模块已发通知）：结束 running 占位，避免 gutter 永久进行中
    useTestResultsStore.getState().invalidateFile(ctx.projectId, ctx.filePath);
    return;
  }
  let output = '';
  const runId = useTaskStore.getState().runTask(plan.command, plan.configId, {
    // 会话名由语言模块产出（与 Debug 同一套），避免 Task Console 回退成整行命令。
    name: plan.label,
    workspace: ctx.workspace,
    cwd: plan.cwd,
    onOutput: (chunk) => {
      if (output.length < MAX_CAPTURED_OUTPUT_CHARS) output += chunk;
    },
    onExit: (exitCode: number) => {
      void finalizeRunResults(output, testCase, ctx, plan.cwd, {
        exitCode,
        command: plan.command,
      });
    },
  });
  if (!runId) {
    // 会话未能创建（如无活动项目）：结束 running 占位，避免图标永久卡在进行中
    useTestResultsStore.getState().invalidateFile(ctx.projectId, ctx.filePath);
    console.error('[TestRun] failed to start test task');
  }
}

/** Run：构造命令并经任务会话启动（语言计划 → Task Console）。
 *  `lsp`：gutter marker 上带的 LSP runnable（tier ①），缺省走快路径启发式。 */
export function runTestCase(
  testCase: TestCaseInfo,
  ctx: TestActionContext,
  lsp: LanguageOverlay | null = null,
): void {
  void (async () => {
    const runRoot = runCwdOf(ctx);
    // Run 开始：清该文件旧状态并标记进行中（gutter 半透明占位）。把单跑目标名交进去，
    // 转圈/禁点只亮该用例，不再整文件误伤兄弟用例。
    useTestResultsStore.getState().beginRun(ctx.projectId, ctx.filePath, testCase.name);
    await launchRun(testCase, ctx, runRoot, lsp);
  })();
}

/** main 入口 Run：Task Console 直跑（语言计划表驱动）。 */
export function runMain(
  entry: MainEntry,
  ctx: TestActionContext,
  lsp: LanguageOverlay | null = null,
): void {
  void (async () => {
    const runRoot = runCwdOf(ctx);
    const plan = await runnerFor(entry.language).planMainRun({
      ctx,
      entry,
      runRoot,
      overlay: lsp ?? undefined,
      io: langIo,
    });
    if (!plan) return; // 阻断（通知已发；main 无 gutter 状态，无需清占位）
    if (ctx.workspace && activeWorkspaceSession(ctx.projectId).key !== ctx.workspace.key) return;
    useTaskStore.getState().runTask(plan.command, plan.configId, {
      name: plan.label,
      workspace: ctx.workspace,
      cwd: plan.cwd,
      onOutput: () => {},
    });
  })();
}

/** Run 单一分发入口（测试用例与 main 共用）：test → runTestCase；main → runMain。 */
export function runTarget(
  target: RunTarget,
  ctx: TestActionContext,
  beforeStart: (workspace: NonNullable<TestActionContext['workspace']>) => Promise<boolean>,
): void {
  void (async () => {
    const workspace = ctx.workspace;
    if (!workspace || !(await beforeStart(workspace))) return;
    if (activeWorkspaceSession(ctx.projectId).key !== workspace.key) return;
    if (target.kind === 'test') {
      runTestCase(target.testCase, ctx, target.overlay ?? null);
    } else {
      runMain(target.entry, ctx, target.overlay ?? null);
    }
  })();
}

/**
 * Debug：pending 开面板 → 交语言模块（native：lldb/dlv；attach：Java jdwp）。
 * 无 Debug 能力的语言（如 TS）直接返回（UI 已隐藏按钮，防御兜底，非失败路径）。
 */
/**
 * 整个 Debug 启动链（preflight 保存 → 构建 → DAP 启动）的项目级单飞位。
 *
 * 同步占位（早于首个 await）：双击 / 连点 / 菜单重复触发在 preflight 阶段就被吞掉，
 * 不会各写一遍盘、各构建一次、各起一条会话（`launchingProjects` 要等构建完成后才置位，
 * 覆盖不到保存与构建窗口）。
 */
const debugChainsInFlight = new Set<string>();

/** 调试提交身份：同项目 + 语言 + 文件 + 目标（测试名/行号）唯一；用于重复提交校验与运行态判定。 */
export function debugSubmissionKey(
  target: RunTarget,
  ctx: Pick<TestActionContext, 'projectId' | 'filePath'>,
): string {
  if (target.kind === 'test') {
    return `${ctx.projectId}|test|${target.testCase.lang}|${ctx.filePath}|${target.testCase.name}`;
  }
  return `${ctx.projectId}|main|${target.entry.language}|${ctx.filePath}|${target.entry.line}`;
}

/**
 * 提交键所属文件（与 `debugSubmissionKey` 同源解析，段位知识只在这里维护）：
 * 第 4 段 = 文件。调用方按文件收窄刷新范围时用——不自行拆键、不硬编码索引。
 */
export function debugSubmissionKeyFile(key: string): string | null {
  const file = key.split('|')[3];
  return file ? file : null;
}

export function debugTarget(
  target: RunTarget,
  ctx: TestActionContext,
  beforeStart: (workspace: NonNullable<TestActionContext['workspace']>) => Promise<boolean>,
): void {
  const lang = targetLang(target);
  const runner = runnerFor(lang);
  const planDebug = runner.planDebug;
  if (!capabilitiesFor(lang).debug || !planDebug) return;
  const submissionKey = debugSubmissionKey(target, ctx);
  const initialStore = useDebugStore.getState();
  if (debugChainsInFlight.has(ctx.projectId) || isProjectLaunchBusy(initialStore, ctx.projectId)) {
    return;
  }
  debugChainsInFlight.add(ctx.projectId);
  void (async () => {
    try {
      if (!ctx.workspace || !(await beforeStart(ctx.workspace))) return;
      if (activeWorkspaceSession(ctx.projectId).key !== ctx.workspace.key) return;
      // 保存期间可能已有别的入口（TitleBar/另一次点击）起了启动链：busy 仍直接放弃；
      // 同目标已有 live 会话则排队等它结束再启动本次提交（不丢弃、不重复构建）。
      const store = useDebugStore.getState();
      if (isProjectLaunchBusy(store, ctx.projectId)) return;
      try {
        await waitForNoLiveSubmission(useDebugStore, ctx.projectId, { submissionKey });
      } catch (error) {
        // 等待超时/取消是预会话失败：走统一失败出口落证据，不静默挂起整条启动链。
        failDebugSession({ projectId: ctx.projectId, message: String(error) });
        return;
      }
      if (isProjectLaunchBusy(useDebugStore.getState(), ctx.projectId)) return;
      // The compatibility executor remains the active native path until the
      // operation backend is switched behind the same contract tests.
      store.beginFlow(ctx.projectId, 'console');
      await planDebug({ ctx, target, io: langIo, submissionKey });
    } finally {
      debugChainsInFlight.delete(ctx.projectId);
    }
  })();
}
