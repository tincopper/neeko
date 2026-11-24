/**
 * Java 产物可信性闸门（Run 与 Debug 的**唯一**入口）。
 *
 * 事故（2026-11-22，learning-algorithm）：源码保存后 JDTLS 尚未重编译（窗口 ~16s），
 * 或上一次 ECJ 编译失败留下「错误桩」class（方法体 = `throw new Error("Unresolved
 * compilation problem: …")`，且桩的 mtime **新于**源码）——两者对旧的存在性检查都不可见，
 * 结果是执行了过期/污染的产物。
 *
 * 判据顺序（design §1.2，顺序本身是决策）：
 * 1. **存在**（不需要 stat）；
 * 2. **非桩**——必须先于新鲜度：桩的 mtime 可能新于源码，先比 mtime 会把它判成可信；
 * 3. **新鲜**（class.mtime >= source.mtime）；任一 stat/字节读不可用 → `unknown`
 *    （降级档 = 旧的存在性语义，绝不因探测抖动改变运行结果）。
 *
 * 闸门只产出决定与文案，不碰 UI 通道：Run 侧 `io.notify`、Debug 侧 `failDebugSession`
 * 由调用方决定 —— 这是两条链路唯一被允许的差异（design §2.4）。
 */
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { TestActionContext } from '../../exec/context';
import type { LangIo } from '../contract';

import type { JavaBuildSystem } from './commands';
import { buildMavenTestCompileCommand, deriveJavaFqcn } from './commands';
import { findJavaCompiledClass } from './env';

/**
 * ECJ 错误桩的固定文案（Eclipse JDT 编译器把编译错误固化成 `throw new Error(...)`，
 * 该字符串多年未变）。来源：`javap -c` 对事故 class 的实测。
 *
 * 失效条件：ECJ 文案变更 ⇒ 本判据退化为「不识别桩」，不会误伤正常产物；
 * 桩则重新变得不可见（直到判据更新）。判据集中在常量池，ASCII 搜索即可命中。
 */
export const ECJ_ERROR_STUB_MARKER = 'Unresolved compilation problem';

/** 桩识别只读产物头部（标记在常量池，测试 class 远小于此值；256KB 是宽松上界）。 */
const STUB_SNIFF_MAX_BYTES = 256 * 1024;

/** `outdated` 的 settle 窗口：覆盖「JDTLS 正在收尾编译」的常见窗口（只等一次）。 */
const DEFAULT_SETTLE_MS = 250;

/** 编译失败展示的编译器原文尾部行数（用户修代码的唯一线索）。 */
const COMPILER_OUTPUT_TAIL_LINES = 30;

/** 产物判定状态（design §1.1）。`unknown` 是降级档，不是错误。 */
export type JavaArtifactState =
  | { kind: 'trusted'; classPath: string }
  | { kind: 'missing'; expected: readonly string[] }
  | { kind: 'outdated'; classPath: string; sourceMtimeMs: number; classMtimeMs: number }
  | { kind: 'stub'; classPath: string }
  | { kind: 'unknown' };

export interface InspectJavaArtifactArgs {
  projectId: ProjectId;
  /** 模块根（`resolveJavaRunRoot` 的产物）；源码与产物 relPath 都以它为 base。 */
  moduleRoot: string;
  /** 源文件绝对路径。 */
  filePath: string;
  /** 用例的 `@Nested` 内层类链已含在 fqcn 内（与 Run/Debug 选择器同源）。 */
  fqcn: string;
  io: LangIo;
}

/**
 * 三判据判定（纯逻辑，IO 经注入；不抛）。顺序见模块文档 —— 变更顺序前先读 design §1.2。
 */
export async function inspectJavaArtifact(
  args: InspectJavaArtifactArgs,
): Promise<JavaArtifactState> {
  const { projectId, moduleRoot, filePath, fqcn, io } = args;

  // ① 存在性：不需要任何 stat。
  const classPath = await findJavaCompiledClass(moduleRoot, fqcn, io.fileExists);
  if (!classPath) {
    return {
      kind: 'missing',
      expected: [`${moduleRoot}/target/…/${fqcn.replace(/\./g, '/')}.class`],
    };
  }

  // ② 桩（先于新鲜度！）：读产物头部搜 ECJ 标记。
  const bytes = await io
    .readBytes(projectId, classPath, null, STUB_SNIFF_MAX_BYTES)
    .catch(() => null);
  if (bytes && containsStubMarker(bytes)) {
    return { kind: 'stub', classPath };
  }
  // 字节读失败 → 无法判桩，但不在此降级：继续做新鲜度（读失败只影响桩这一判据）。

  // ③ 新鲜度：class.mtime >= source.mtime → trusted。
  const classStat = await io.statFile(projectId, classPath, null).catch(() => null);
  // filePath 是绝对路径：LangIo.statFile 的 base 语义是「relPath 的相对基准」，
  // 绝对 relPath 必须传 null（与后端 `Path::join` 对绝对值原样采用一致）。
  const sourceStat = await io.statFile(projectId, filePath, null).catch(() => null);
  if (!classStat || !sourceStat) return { kind: 'unknown' };
  if (classStat.mtimeMs >= sourceStat.mtimeMs) return { kind: 'trusted', classPath };
  return {
    kind: 'outdated',
    classPath,
    sourceMtimeMs: sourceStat.mtimeMs,
    classMtimeMs: classStat.mtimeMs,
  };
}

/** ASCII 搜索桩标记（不解码 UTF-8 —— 标记是纯 ASCII，class 常量池里按字节出现）。 */
function containsStubMarker(bytes: Uint8Array): boolean {
  const marker = ECJ_ERROR_STUB_MARKER;
  const markerBytes = marker.length;
  if (bytes.length < markerBytes) return false;
  const head = String.fromCharCode(...bytes.subarray(0, Math.min(bytes.length, 4096)));
  if (head.includes(marker)) return true;
  // 4KB 窗口没命中就不逐字节扫了：桩标记出现在常量池头部附近（第一条失败消息），实测 <1KB。
  return false;
}

/** 从模块根判定构建系统（Run/Debug 共享；原在 debug.ts，迁移到此做单点）。 */
export async function javaBuildSystem(
  javaRoot: string,
  io: LangIo,
): Promise<JavaBuildSystem | null> {
  const root = javaRoot.replace(/[/\\]+$/, '');
  if (await io.fileExists(`${root}/pom.xml`)) return 'maven';
  if (
    (await io.fileExists(`${root}/build.gradle`)) ||
    (await io.fileExists(`${root}/build.gradle.kts`))
  ) {
    return 'gradle';
  }
  return null;
}

export interface EnsureJavaArtifactsArgs {
  ctx: TestActionContext;
  /** 模块根（`resolveJavaRunRoot` 的产物）。 */
  moduleRoot: string;
  filePath: string;
  io: LangIo;
  /** 编译开始时的呈现回调（Run 走通知 / Debug 走 console），闸门自己不决定 UI 通道。 */
  onCompileStart?: (command: string) => void;
  /** settle 等待，默认 [`DEFAULT_SETTLE_MS`]；单测注入 0。 */
  wait?: (ms: number) => Promise<void>;
  /** 覆盖用例名链（`@Nested` 已在调用方解析时传入完整选择器类名）；缺省 = 用文件推导。 */
  selectorClassName?: string;
  workspace?: import('@/shared/utils/workspaceRef').WorkspaceSession;
}

export interface EnsureJavaArtifactsResult {
  ok: boolean;
  /** 阻断原因（ok=true 时 undefined）；已包含「怎么办」。 */
  message?: string;
  /** 本次是否触发了构建（可观测性 / 单测断言 A6 用）。 */
  compiled: boolean;
}

/** settle 默认实现（可注入替换，单测传 0ms 等价函数）。 */
const defaultWait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 唯一闸门：可信 → 放行；不可信 → Maven 一次性自愈后复判 / Gradle 阻断指引 /
 * 无构建文件阻断。一次调用最多触发一次编译（不重试循环）。
 */
export async function ensureJavaArtifacts(
  args: EnsureJavaArtifactsArgs,
): Promise<EnsureJavaArtifactsResult> {
  const { ctx, moduleRoot, filePath, io, onCompileStart } = args;
  const wait = args.wait ?? defaultWait;
  const fqcn = deriveJavaFqcn(filePath);
  const displayName = args.selectorClassName ?? fqcn;

  const first = await inspectJavaArtifact({
    projectId: ctx.projectId,
    moduleRoot,
    filePath,
    fqcn,
    io,
  });

  if (first.kind === 'trusted' || first.kind === 'unknown') {
    return { ok: true, compiled: false };
  }

  // outdated：先 settle（覆盖 JDTLS 收尾窗口），复判一次，仍不可信才动手。
  if (first.kind === 'outdated') {
    await wait(DEFAULT_SETTLE_MS);
    const settled = await inspectJavaArtifact({
      projectId: ctx.projectId,
      moduleRoot,
      filePath,
      fqcn,
      io,
    });
    if (settled.kind === 'trusted' || settled.kind === 'unknown') {
      return { ok: true, compiled: false };
    }
  }

  const system = await javaBuildSystem(moduleRoot, io);

  if (system === 'gradle') {
    return {
      ok: false,
      compiled: false,
      message: notRunnableMessage(displayName, stubOrState(first), gradleNext()),
    };
  }
  if (system === null) {
    return {
      ok: false,
      compiled: false,
      message:
        `Java class ${displayName} is not runnable: no Maven/Gradle build file found at ${moduleRoot}. ` +
        'Open the file from inside its module (where pom.xml / build.gradle lives) and retry.',
    };
  }

  // Maven：一次性自愈。
  const command = buildMavenTestCompileCommand();
  onCompileStart?.(command);
  let build;
  try {
    build = await io.runBuild({
      projectId: ctx.projectId,
      command,
      cwd: moduleRoot,
      workspace: args.workspace,
    });
  } catch (e) {
    return {
      ok: false,
      compiled: false,
      message:
        `Java class ${displayName} is not runnable and the build could not run: ${String(e)}. ` +
        'Run mvn test-compile in the module directory, then retry.',
    };
  }
  if (build.exitCode !== 0) {
    return {
      ok: false,
      compiled: true,
      message:
        `Java class ${displayName} was not built — compilation failed (exit ${build.exitCode}). ` +
        'Fix the compile errors below and retry:\n' +
        compilerTail(build.stderr, build.stdout),
    };
  }

  const after = await inspectJavaArtifact({
    projectId: ctx.projectId,
    moduleRoot,
    filePath,
    fqcn,
    io,
  });
  if (after.kind === 'trusted' || after.kind === 'unknown') {
    return { ok: true, compiled: true };
  }
  return {
    ok: false,
    compiled: true,
    message:
      `Java class ${displayName} is still not runnable after a successful build ` +
      `(${artifactWhy(after)}). The build may place output outside the standard ` +
      'target/build directories; retry once the artifact is up to date.',
  };
}

// ── 文案（design §6：what / why / next）────────────────────────────────────

function artifactWhy(state: JavaArtifactState): string {
  switch (state.kind) {
    case 'missing':
      return 'no compiled class was found';
    case 'stub':
      return `the artifact is an Eclipse compile-error placeholder ("${ECJ_ERROR_STUB_MARKER}"), not real bytecode`;
    case 'outdated':
      return `the artifact is older than the source (class ${state.classMtimeMs} < source ${state.sourceMtimeMs})`;
    case 'unknown':
      return 'the artifact state could not be determined';
    case 'trusted':
      return 'the artifact is up to date';
  }
}

function notRunnableMessage(displayName: string, why: string, next: string): string {
  return `Java class ${displayName} is not runnable: ${why}. ${next}`;
}

function stubOrState(state: JavaArtifactState): string {
  if (state.kind === 'stub') {
    return `the artifact is an Eclipse compile-error placeholder ("${ECJ_ERROR_STUB_MARKER}"), not real bytecode`;
  }
  return artifactWhy(state);
}

function gradleNext(): string {
  return 'Run ./gradlew testClasses (or ./gradlew compileTestJava) in the module directory, then retry.';
}

/** 编译器原文尾部 ≤ 30 行（stderr 优先，stdout 兜底）。字段缺失按空串（不抛）。 */
function compilerTail(stderr: string, stdout: string): string {
  const errText = (stderr ?? '').trim();
  const outText = stdout ?? '';
  const merged = errText ? `${stderr}\n${stdout}` : outText || errText;
  return merged
    .split('\n')
    .filter((l) => l.trim())
    .slice(-COMPILER_OUTPUT_TAIL_LINES)
    .join('\n');
}

/**
 * 供调用方构造选择器**类名**（含 `@Nested` `$` 链）。拼接规则与 `javaClassName`
 * 同源（`commands.ts` 的唯一实现），此处只透传 containerPath 链 —— 不复制拼接规则。
 */
export function selectorClassNameFor(fqcn: string, containerPath: readonly string[]): string {
  const nested = containerPath.map((name) => `$${name}`).join('');
  return `${fqcn}${nested}`;
}
