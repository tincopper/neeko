// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { LangIo } from '../../contract';
import type { TestActionContext } from '../../exec/context';
import { ensureJavaArtifacts, inspectJavaArtifact } from '../artifacts';

const P1 = 'p1' as ProjectId;
const MODULE = '/repo/learning-algorithm';
const FILE = `${MODULE}/src/main/java/com/tomgs/algorithm/array/ArrayTest3.java`;
const FQCN = 'com.tomgs.algorithm.array.ArrayTest3';
const CLASS_PATH = `${MODULE}/target/classes/com/tomgs/algorithm/array/ArrayTest3.class`;

const ctx: TestActionContext = { projectId: P1, filePath: FILE, projectPath: '/repo' };

interface IoSpec {
  existing?: string[];
  classMtimeMs?: number;
  sourceMtimeMs?: number;
  classBytes?: Uint8Array;
  statFails?: boolean;
  buildResult?: { exitCode: number; stdout: string; stderr: string };
  buildThrows?: string;
  pom?: boolean;
}

/** 可编程 fake LangIo：按 spec 装配，记录 runBuild 调用次数与参数。 */
function ioFor(
  spec: IoSpec = {},
): LangIo & { runBuildCalls: Array<{ command: string; cwd: string }> } {
  const runBuildCalls: Array<{ command: string; cwd: string }> = [];
  const exists = new Set(spec.existing ?? [CLASS_PATH]);
  if (spec.pom !== false) exists.add(`${MODULE}/pom.xml`);
  const io: LangIo = {
    fileExists: (p) => Promise.resolve(exists.has(p)),
    readText: () => Promise.resolve(null),
    statFile: (async (_pid, relPath, base) => {
      if (spec.statFails) return null;
      const abs = base ? `${base}/${relPath}` : relPath;
      if (abs === CLASS_PATH) return { size: 100, mtimeMs: spec.classMtimeMs ?? 1_000 };
      if (abs === FILE) return { size: 100, mtimeMs: spec.sourceMtimeMs ?? 1_000 };
      return null;
    }) as LangIo['statFile'],
    readBytes: (async (_pid, relPath) => {
      if (relPath === CLASS_PATH) return spec.classBytes ?? new Uint8Array(8);
      return null;
    }) as LangIo['readBytes'],
    homeDir: () => Promise.resolve('/home'),
    targetPlatform: () => 'unix',
    lspRequest: () => Promise.resolve(null),
    runBuild: async ({ command, cwd }) => {
      runBuildCalls.push({ command, cwd });
      if (spec.buildThrows) throw new Error(spec.buildThrows);
      return spec.buildResult ?? { exitCode: 0, stdout: '', stderr: '' };
    },
    notify: () => undefined,
    confirm: () => Promise.resolve(true),
  };
  return Object.assign(io, { runBuildCalls });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('inspectJavaArtifact — 三判据与顺序', () => {
  it('产物命中且 mtime 新于源码 → trusted', async () => {
    const io = ioFor({ classMtimeMs: 2_000, sourceMtimeMs: 1_000 });
    await expect(
      inspectJavaArtifact({ projectId: P1, moduleRoot: MODULE, filePath: FILE, fqcn: FQCN, io }),
    ).resolves.toEqual({ kind: 'trusted', classPath: CLASS_PATH });
  });

  it('无产物 → missing（不需要 stat）', async () => {
    const io = ioFor({ existing: [`${MODULE}/pom.xml`] });
    const state = await inspectJavaArtifact({
      projectId: P1,
      moduleRoot: MODULE,
      filePath: FILE,
      fqcn: FQCN,
      io,
    });
    expect(state.kind).toBe('missing');
  });

  it('产物 mtime 早于源码 → outdated（带两个 mtime）', async () => {
    const io = ioFor({ classMtimeMs: 500, sourceMtimeMs: 1_000 });
    await expect(
      inspectJavaArtifact({ projectId: P1, moduleRoot: MODULE, filePath: FILE, fqcn: FQCN, io }),
    ).resolves.toEqual({
      kind: 'outdated',
      classPath: CLASS_PATH,
      sourceMtimeMs: 1_000,
      classMtimeMs: 500,
    });
  });

  /** 事故核心：ECJ 桩的 mtime **新于**源码。顺序错了就会判成 trusted。 */
  it('桩且 mtime 新于源码 → stub（而非 trusted，钉住判据顺序）', async () => {
    const stub = new TextEncoder().encode(
      'cafe babe ... Unresolved compilation problem: \n\tList cannot be resolved to a type\n',
    );
    const io = ioFor({ classBytes: stub, classMtimeMs: 3_000, sourceMtimeMs: 1_000 });
    await expect(
      inspectJavaArtifact({ projectId: P1, moduleRoot: MODULE, filePath: FILE, fqcn: FQCN, io }),
    ).resolves.toEqual({ kind: 'stub', classPath: CLASS_PATH });
  });

  it('stat 不可用 → unknown（降级档）', async () => {
    const io = ioFor({ statFails: true });
    await expect(
      inspectJavaArtifact({ projectId: P1, moduleRoot: MODULE, filePath: FILE, fqcn: FQCN, io }),
    ).resolves.toEqual({ kind: 'unknown' });
  });

  it('字节读失败 → 跳过桩判据，继续新鲜度（不误降级）', async () => {
    const io = ioFor({ classBytes: undefined, classMtimeMs: 2_000, sourceMtimeMs: 1_000 });
    const state = await inspectJavaArtifact({
      projectId: P1,
      moduleRoot: MODULE,
      filePath: FILE,
      fqcn: FQCN,
      io: { ...io, readBytes: () => Promise.resolve(null) },
    });
    expect(state).toEqual({ kind: 'trusted', classPath: CLASS_PATH });
  });
});

describe('ensureJavaArtifacts — 决策表', () => {
  it('A6 热路径：trusted → 零构建调用', async () => {
    const io = ioFor({ classMtimeMs: 2_000, sourceMtimeMs: 1_000 });
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait: async () => undefined,
    });
    expect(result).toEqual({ ok: true, compiled: false });
    expect(io.runBuildCalls).toHaveLength(0);
  });

  it('unknown → 放行且零构建（R5 降级不回归）', async () => {
    const io = ioFor({ statFails: true });
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait: async () => undefined,
    });
    expect(result).toEqual({ ok: true, compiled: false });
    expect(io.runBuildCalls).toHaveLength(0);
  });

  it('A2 outdated → settle 后复判仍过期 → Maven 一次编译 → 放行', async () => {
    // settle 复判仍是 500 < 1000 → 触发编译；编译后 mtime 2_000 > 1_000 → trusted
    let classMtime = 500;
    const io = ioFor({ sourceMtimeMs: 1_000 });
    io.statFile = (async (_pid, relPath, base) => {
      const abs = base ? `${base}/${relPath}` : relPath;
      if (abs === CLASS_PATH) return { size: 100, mtimeMs: classMtime };
      if (abs === FILE) return { size: 100, mtimeMs: 1_000 };
      return null;
    }) as LangIo['statFile'];
    io.runBuild = async ({ command, cwd }) => {
      io.runBuildCalls.push({ command, cwd });
      classMtime = 2_000; // 编译落盘
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const wait = vi.fn().mockResolvedValue(undefined);
    const onCompileStart = vi.fn();
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait,
      onCompileStart,
    });
    expect(wait).toHaveBeenCalledTimes(1);
    expect(onCompileStart).toHaveBeenCalledWith('mvn -q -B test-compile');
    expect(io.runBuildCalls).toEqual([{ command: 'mvn -q -B test-compile', cwd: MODULE }]);
    expect(result).toEqual({ ok: true, compiled: true });
  });

  it('A3 Maven 编译失败 → 阻断且消息含编译器原文', async () => {
    const io = ioFor({
      existing: [`${MODULE}/pom.xml`], // missing → 编译
      buildResult: {
        exitCode: 1,
        stdout: '',
        stderr: 'src/x.java:11: cannot find symbol\nsymbol: class List',
      },
    });
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait: async () => undefined,
    });
    expect(result.ok).toBe(false);
    expect(result.compiled).toBe(true);
    expect(result.message).toContain('compilation failed');
    expect(result.message).toContain('cannot find symbol');
    expect(io.runBuildCalls).toHaveLength(1);
  });

  it('编译成功但产物仍不可信 → 阻断并说明', async () => {
    const stub = new TextEncoder().encode('... Unresolved compilation problem ...');
    // 桩 + pom：编译 exit 0（罕见：ECJ 在 IDE 里产出桩、Maven 没重写）→ 复判仍 stub
    const io = ioFor({ classBytes: stub, classMtimeMs: 3_000, sourceMtimeMs: 1_000 });
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait: async () => undefined,
    });
    expect(result.ok).toBe(false);
    expect(result.compiled).toBe(true);
    expect(result.message).toContain('still not runnable');
  });

  it('A5 Gradle：不编译，阻断带 ./gradlew 指引', async () => {
    const io = ioFor({
      existing: [CLASS_PATH, `${MODULE}/build.gradle`],
      classMtimeMs: 500,
      sourceMtimeMs: 1_000,
      pom: false,
    });
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait: async () => undefined,
    });
    expect(result.ok).toBe(false);
    expect(result.compiled).toBe(false);
    expect(result.message).toContain('./gradlew testClasses');
    expect(io.runBuildCalls).toHaveLength(0);
  });

  it('无构建文件 → 阻断并说明', async () => {
    const io = ioFor({
      existing: [CLASS_PATH],
      pom: false,
      classMtimeMs: 500,
      sourceMtimeMs: 1_000,
    });
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait: async () => undefined,
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('no Maven/Gradle build file found');
    expect(io.runBuildCalls).toHaveLength(0);
  });

  it('runBuild 抛错（无 mvn / IPC）→ 阻断且不伪装成功', async () => {
    const io = ioFor({ existing: [`${MODULE}/pom.xml`], buildThrows: 'spawn failed' });
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait: async () => undefined,
    });
    expect(result.ok).toBe(false);
    expect(result.compiled).toBe(false);
    expect(result.message).toContain('could not run');
  });

  it('outdated → settle 复判转 trusted（JDTLS 收尾窗口）→ 放行且零构建', async () => {
    // settle 前 class 500 < source 1000；settle 后 class 2000 >= 1000
    let classMtime = 500;
    const io = ioFor({});
    io.statFile = (async (_pid, relPath, base) => {
      const abs = base ? `${base}/${relPath}` : relPath;
      if (abs === CLASS_PATH) return { size: 10, mtimeMs: classMtime };
      if (abs === FILE) return { size: 10, mtimeMs: 1_000 };
      return null;
    }) as LangIo['statFile'];
    const wait = vi.fn().mockImplementation(async () => {
      classMtime = 2_000; // JDTLS 在窗口内落盘
    });
    const result = await ensureJavaArtifacts({
      ctx,
      moduleRoot: MODULE,
      filePath: FILE,
      io,
      wait,
    });
    expect(result).toEqual({ ok: true, compiled: false });
    expect(io.runBuildCalls).toHaveLength(0);
  });
});
