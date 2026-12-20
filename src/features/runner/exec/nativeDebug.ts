/**
 * native Debug 通用编排（Rust / Go 的**同一套 5 步**：无头构建 → 产物解析 → DAP 启动，
 * 含各自的失败呈现）。语言差异由 [`NativeDebugHooks`] 注入，故本模块不认识任何语言。
 *
 * 方案 B 阶段 3：原 `exec/native.ts` 把 rust/go 两条分支写在同一文件里（`lang === 'go'` 判断 +
 * 各自命令构造），现按「通用编排 + 语言 hook」拆开 —— 新增一门 native 语言只需实现三个 hook，
 * 编排（提示文案、失败路径、会话启动）零改动。
 *
 * 编排层不做 IO：构建经 `languages/io` 的 [`langIo`]（唯一 IO 边界），语言 hook 也不直接触 Tauri。
 */
import { useDebugStore } from '@/features/runner/store/debugStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';

import type { DebugRunRecipe } from '../debug/contracts';
import { requestOf } from '../debug/mapping';
import { langIo } from '../languages/io';
import type { RunTarget } from '../runTarget';
import {
  hasLiveSubmission,
  isProjectLaunchBusy,
  waitForNoLiveSubmission,
} from '../store/debug/sessionSelectors';

import type { TestActionContext } from './context';
import { runCwdOf } from './context';
import { failDebugSession } from './debugConsole';
import type { NativeDebugLaunchConfig, TestBinaryResult } from './nativeBuild';

/** Phase 1 无头构建的产物（退出码 + 双流管道输出，与后端 DTO 对齐）。 */
export interface NativeDebugBuild {
  exitCode: number;
  /** stdout：产物解析通道（如 cargo `--message-format=json` 行）。 */
  stdout: string;
  /** stderr：报错流（构建失败诊断展示用）。 */
  stderr: string;
  /**
   * 显式产物绝对路径（如 `go test -c -o` 的确定路径）；缺省 = 由语言 hook 从 stdout 解析。
   */
  programPath?: string;
  /**
   * 会话显示名的语言作用域（Go 包目录 / Rust crate 名）。
   *
   * 由 build 阶段（唯一拿到 ctx 的阶段）产出，`launchConfig` 只消费 ——
   * 仅凭用例方法名无法区分不同包 / crate 里的同名用例。
   */
  sessionScope?: string;
}

/**
 * 一门语言的 native debug 三件事。
 *
 * `build` 抛错即视为「构建无法运行」（含命令与 cwd），编排层据此落 console + 通知；
 * `parse` 返回显式失败分类（`binary_not_found` / `binary_ambiguous`）而非静默 null。
 */
export interface NativeDebugHooks {
  /** 无头构建（命令构造 + 后端管道进程）。 */
  build(target: RunTarget, ctx: TestActionContext): Promise<NativeDebugBuild>;
  /** 从构建输出定位调试产物（`sourceHint` = 被编辑文件，用于多产物消歧）。 */
  parse(target: RunTarget, build: NativeDebugBuild, ctx: TestActionContext): TestBinaryResult;
  /** 把产物路径翻成该语言适配器的 launch 载荷（`scope` 由 build 阶段给出）。 */
  launchConfig(
    target: RunTarget,
    program: string,
    cwd: string,
    scope?: string,
  ): NativeDebugLaunchConfig;
}

/**
 * 执行一条构建命令并归一化结果；spawn 失败抛错（含命令与 cwd）—— 调用方按 §5 显式通知。
 */
export async function runNativeBuild(
  ctx: TestActionContext,
  command: string,
  cwd: string,
): Promise<NativeDebugBuild> {
  try {
    const result = await langIo.runBuild({
      projectId: ctx.projectId,
      command,
      cwd,
      workspace: ctx.workspace,
    });
    return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new Error(`Headless build failed: ${detail} (command: ${command}, cwd: ${cwd})`);
  }
}

/**
 * native Debug（测试与 main 共用）：无头构建 → 产物解析 → DAP 启动。
 * 成功由 `startWithConfig` 切 session tab；构建失败/产物缺失/歧义落 console tab
 * （附构建日志尾部）+ notification；DAP 启动失败走 launchSession 既有错误路径
 * （已落 console + 通知，此处不重复）。Task Console 永不参与，零静默 return。
 */
export async function runNativeDebug(
  hooks: NativeDebugHooks,
  target: RunTarget,
  ctx: TestActionContext,
  submissionKey?: string,
): Promise<void> {
  const debug = useDebugStore.getState();
  // 构建期也属于启动链：与 DAP 启动共用忙判定，避免并发点击产生重复构建/重复会话。
  if (isProjectLaunchBusy(debug, ctx.projectId)) return;
  // 同目标已有 live 会话时排队等待它结束，再构建启动本次提交（不重新构建、不覆盖上一轮记录/日志）。
  // 未被阻塞时保持同步直达 beginLaunch（构建进度要立即可见）。
  if (hasLiveSubmission(debug, ctx.projectId, submissionKey)) {
    try {
      await waitForNoLiveSubmission(useDebugStore, ctx.projectId, { submissionKey });
    } catch (error) {
      failDebugSession({ projectId: ctx.projectId, message: String(error) });
      return;
    }
  }
  const label = target.kind === 'test' ? 'Building test binary…' : 'Building main binary…';
  // 新起点：清空上一轮启动缓冲 + 打开面板（构建进度必须立即可见）。
  debug.beginLaunch(ctx.projectId);
  debug.beginFlow(ctx.projectId, 'console');
  debug.beginBuild(ctx.projectId, label);
  // 本模块要推的第一行也必须有归属：显式带 `ctx.projectId`，不依赖调用方先「认领」。
  debug.pushConsoleFor(ctx.projectId, 'sys', label);
  let build: NativeDebugBuild;
  try {
    build = await hooks.build(target, ctx);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    failDebugSession({ projectId: ctx.projectId, message });
    return;
  } finally {
    useDebugStore.getState().endBuild(ctx.projectId);
  }
  if (build.exitCode !== 0) {
    failDebugSession({
      projectId: ctx.projectId,
      message:
        target.kind === 'test'
          ? 'Build failed; debug not started (see the build log in the DebugPanel console)'
          : 'Main build failed; debug not started (see the build log in the DebugPanel console)',
      detail: { stdout: build.stdout, stderr: build.stderr },
    });
    return;
  }
  const parsed = hooks.parse(target, build, ctx);
  if (!parsed.ok) {
    failDebugSession({
      projectId: ctx.projectId,
      message:
        parsed.error === 'binary_ambiguous'
          ? target.kind === 'test'
            ? 'Multiple test binaries found; cannot pick a debug target, debug not started'
            : 'Multiple main binaries found; cannot pick a debug target, debug not started'
          : target.kind === 'test'
            ? 'No unique test binary: the build produced no test artifact, debug not started'
            : 'Main binary not found: the build produced no executable, debug not started',
      detail: { stdout: build.stdout, stderr: build.stderr },
    });
    return;
  }
  const cwd = runCwdOf(ctx);
  if (ctx.workspace && activeWorkspaceSession(ctx.projectId).key !== ctx.workspace.key) {
    failDebugSession({
      projectId: ctx.projectId,
      message: 'Workspace changed during debug build; debug not started.',
    });
    return;
  }
  try {
    const launchConfig = hooks.launchConfig(target, parsed.path, cwd, build.sessionScope);
    const session = await useDebugStore.getState().startWithConfig(
      ctx.projectId,
      launchConfig,
      // 会话发起源：切换会话时若还没有停点帧（main 会话 stopOnEntry=false），
      // 就用它把编辑器带回「这次调试是从哪个文件发起的」。
      // reset:false 保留构建期日志，completeLaunch 会把它并入新会话的 console。
      { originSource: ctx.filePath, reset: false, submissionKey },
    );
    if (session) {
      const request = requestOf(
        target,
        ctx,
        submissionKey ?? `${ctx.projectId}|native|${ctx.filePath}`,
        launchConfig.name,
      );
      const recipe: DebugRunRecipe = { kind: 'native', request };
      useDebugStore
        .getState()
        .setLastLaunch(
          { projectId: ctx.projectId, label: request.label, recipe },
          session.sessionId,
        );
    }
  } catch {
    // DAP 启动失败：launchSession 错误路径已处理，此处不重复通知
  }
}
