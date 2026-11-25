// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { TestCaseInfo } from '../../syntax/contract';
import { goMainSessionLabel, goSessionScope, goTestSessionLabel } from '../go/names';
import { javaMainSessionLabel, javaTestSessionLabel } from '../java/names';
import { pathSegment, rustMainSessionLabel, rustTestSessionLabel } from '../rust/names';
import { mainSessionLabel } from '../sessionName';
import { tsTestSessionLabel } from '../ts/names';

const goCase: TestCaseInfo = { name: 'TestAdd', line: 3, lang: 'go' };
const goBench: TestCaseInfo = { name: 'BenchmarkAdd', line: 9, lang: 'go', variant: 'benchmark' };
const rustCase: TestCaseInfo = { name: 'parse_simple', line: 1, lang: 'rust' };
const tsCase: TestCaseInfo = { name: 'adds', line: 1, lang: 'ts' };

/**
 * 会话显示名的**跨语言不变式**：Run 与 Debug 用同一套构造，只有动词不同。
 *
 * 这条约束来自两次真实回归：
 * ① Debug 名只有方法名 → 同名用例在 selector 里无法区分；
 * ② Run 名没有语言构造 → Task Console 回退成整行 shell 命令，与 Debug 口径分叉。
 */
describe('会话显示名：Run 与 Debug 同源，只换动词', () => {
  it('Go：Run 与 Debug 只差动词，包目录进名', () => {
    expect(goTestSessionLabel('Run', goCase, 'pkg/math')).toBe('Run test: pkg/math.TestAdd');
    expect(goTestSessionLabel('Debug', goCase, 'pkg/math')).toBe('Debug test: pkg/math.TestAdd');
    expect(goMainSessionLabel('Run', 'cmd/agent')).toBe('Run main: cmd/agent');
    expect(goMainSessionLabel('Debug', 'cmd/agent')).toBe('Debug main: cmd/agent');
  });

  it('Go 基准用 benchmark 词而非 test', () => {
    expect(goTestSessionLabel('Run', goBench, 'pkg/math')).toBe(
      'Run benchmark: pkg/math.BenchmarkAdd',
    );
    expect(goTestSessionLabel('Debug', goBench)).toBe('Debug benchmark: BenchmarkAdd');
  });

  it('Go 根包（`.` / `./` / 空）不前缀作用域', () => {
    expect(goSessionScope('.')).toBeUndefined();
    expect(goSessionScope('./')).toBeUndefined();
    expect(goSessionScope('')).toBeUndefined();
    expect(goSessionScope(null)).toBeUndefined();
    expect(goSessionScope('./pkg/math')).toBe('pkg/math');
    expect(goTestSessionLabel('Run', goCase, goSessionScope('.'))).toBe('Run test: TestAdd');
  });

  it('Rust：Run 与 Debug 只差动词，crate 进名', () => {
    expect(rustTestSessionLabel('Run', rustCase, 'neeko')).toBe('Run test: neeko::parse_simple');
    expect(rustTestSessionLabel('Debug', rustCase, 'neeko')).toBe(
      'Debug test: neeko::parse_simple',
    );
    expect(rustMainSessionLabel('Run', 'neeko')).toBe('Run main: neeko');
    // 无 crate 作用域：不留下孤立的 `::`。
    expect(rustTestSessionLabel('Run', rustCase)).toBe('Run test: parse_simple');
    expect(rustMainSessionLabel('Run')).toBe('Run main');
  });

  it('pathSegment 兼容 POSIX / Windows 分隔符', () => {
    expect(pathSegment('/repo/src-tauri')).toBe('src-tauri');
    expect(pathSegment('C:\\repo\\crates\\core')).toBe('core');
    expect(pathSegment('/repo/')).toBe('repo');
    expect(pathSegment('')).toBeUndefined();
  });

  it('Java：Run 与 Debug 只差动词，全限定类名进名', () => {
    const file = 'src/main/java/com/acme/ArrayTest.java';
    expect(javaTestSessionLabel('Run', file, { name: 'test1', line: 5, lang: 'java' })).toBe(
      'Run test: com.acme.ArrayTest#test1',
    );
    expect(javaTestSessionLabel('Debug', file, { name: 'test1', line: 5, lang: 'java' })).toBe(
      'Debug test: com.acme.ArrayTest#test1',
    );
    expect(javaMainSessionLabel('Run', 'src/main/java/com/acme/App.java')).toBe(
      'Run main: com.acme.App',
    );
  });

  it('Java 嵌套类（@Nested）用 $ 链，Run/Debug 一致', () => {
    const file = 'src/main/java/com/acme/OuterTest.java';
    const nested: TestCaseInfo = {
      name: 'inner',
      line: 9,
      lang: 'java',
      containerPath: ['Inner'],
    };
    expect(javaTestSessionLabel('Run', file, nested)).toBe(
      'Run test: com.acme.OuterTest$Inner#inner',
    );
    expect(javaTestSessionLabel('Debug', file, nested)).toBe(
      'Debug test: com.acme.OuterTest$Inner#inner',
    );
  });

  it('TS：文件段进名（同名用例常见）', () => {
    expect(tsTestSessionLabel('Run', tsCase, 'src/a.test.ts')).toBe('Run test: src/a.test.ts:adds');
  });

  /**
   * main 名的形态与**退化规则**只有一个实现（`sessionName.ts`）：
   * 各语言 `names.ts` 与 Debug 面板的 Application entries 直跑都委托它。
   * 曾经三处各写一份，于是根包（`.`）在 Run 侧显示 `Run main: .`、Debug 侧又是另一种。
   */
  it('main 名：Run/Debug 同形，且退化规则唯一', () => {
    expect(mainSessionLabel('Run', 'cmd/agent')).toBe('Run main: cmd/agent');
    expect(mainSessionLabel('Debug', 'cmd/agent')).toBe('Debug main: cmd/agent');
    expect(goMainSessionLabel('Run', 'cmd/agent')).toBe('Run main: cmd/agent');
    expect(rustMainSessionLabel('Run', 'neeko')).toBe('Run main: neeko');
    // 根包 / 名为 main 的入口不重复一遍（`Run main: main` 只是噪音）。
    for (const scope of ['main', '', null, undefined, '.']) {
      expect(mainSessionLabel('Run', scope)).toBe('Run main');
      expect(goMainSessionLabel('Run', scope)).toBe('Run main');
      expect(rustMainSessionLabel('Debug', scope)).toBe('Debug main');
    }
  });
});

/**
 * 回归：Run 与 Debug 的**作用域输入**必须同源，不能只共用字符串模板。
 *
 * Rust 的 Debug 用 `resolveCargoManifestDirForFile`（该文件所属 crate），而 Run 曾用
 * `resolveCargoManifestDir`（只看项目根）—— workspace member 的同一用例于是在
 * Console 显示根 crate、在 Debug 徽标显示真实 crate，恰好是「同名无法区分」的复发。
 */
describe('Rust 作用域：Run 与 Debug 用同一个探测函数', () => {
  it('workspace member 的 Run label 用该文件所属 crate', async () => {
    const { runnerFor } = await import('../registry');
    const probe = async (p: string) =>
      p === '/proj/Cargo.toml' || p === '/proj/packages/foo/Cargo.toml';
    const run = await runnerFor('rust').planTestRun({
      ctx: { projectId: 'p1', filePath: 'packages/foo/src/lib.rs', projectPath: '/proj' },
      testCase: { name: 'parse_simple', line: 1, lang: 'rust' },
      runRoot: '/proj',
      io: { fileExists: probe } as never,
    });
    expect(run?.label).toBe('Run test: foo::parse_simple');
  });
});
