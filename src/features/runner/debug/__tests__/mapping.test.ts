// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { configRequestOf, javaRequestOf, nativeRequestOf } from '../mapping';

const ctx = {
  projectId: 'p1' as never,
  filePath: 'pkg/example_test.go',
  projectPath: '/repo',
  workspace: undefined,
};

const target = {
  kind: 'test' as const,
  testCase: { name: 'TestExample/case01', line: 12, lang: 'go' as const },
};

describe('Debug operation request mapping', () => {
  it('creates a native request without a resolved program or build command', () => {
    const request = nativeRequestOf(target, ctx, 'p1|go|example', 'Debug test');

    expect(request.projectId).toBe('p1');
    expect(request.worktreePath).toBeNull();
    expect(request.originSource).toBe('pkg/example_test.go');
    expect(request.submissionKey).toBe('p1|go|example');
    expect(request.target).toEqual({
      kind: 'native',
      language: 'go',
      targetKind: 'test',
      sourceFile: 'pkg/example_test.go',
      selector: 'TestExample/case01',
      variant: null,
      enrichment: null,
    });
    expect(request).not.toHaveProperty('program');
    expect(request).not.toHaveProperty('buildCommand');
  });

  it('keeps benchmark variant and workspace identity on native requests', () => {
    const request = nativeRequestOf(
      {
        kind: 'test',
        testCase: { name: 'BenchmarkAdd', line: 4, lang: 'go', variant: 'benchmark' },
      },
      {
        ...ctx,
        workspace: { key: 'p1|wt:/repo/wt', projectId: 'p1' as never, worktreePath: '/repo/wt' },
      },
      'p1|go|bench',
      'Debug benchmark: pkg.BenchmarkAdd',
    );

    expect(request.worktreePath).toBe('/repo/wt');
    expect(request.target).toMatchObject({
      kind: 'native',
      targetKind: 'test',
      selector: 'BenchmarkAdd',
      variant: 'benchmark',
    });
  });

  it('creates a config request with the launch config and current file', () => {
    const config = {
      name: 'cfg',
      type: 'lldb',
      request: 'launch',
      program: '${workspaceFolder}/app',
      cwd: '${workspaceFolder}',
      args: [],
      mode: null,
      preLaunchTask: null,
      stopOnEntry: false,
    };
    const request = configRequestOf('p1' as never, '/repo', config, {
      originSource: 'src/main.rs',
      currentFile: 'src/main.rs',
      submissionKey: 'p1|config|cfg',
    });

    expect(request.label).toBe('cfg');
    expect(request.worktreePath).toBe('/repo');
    expect(request.originSource).toBe('src/main.rs');
    expect(request.submissionKey).toBe('p1|config|cfg');
    expect(request.target).toEqual({
      kind: 'config',
      config,
      currentFile: 'src/main.rs',
    });
  });

  it('creates a Java wire request with JDTLS target data and no resolved classpath', () => {
    const request = javaRequestOf(
      'p1' as never,
      '/repo',
      {
        probeClass: 'com.example.A',
        cwd: '/repo/module',
        testName: 'Debug test: com.example.A',
        mainClass: 'org.junit.platform.console.ConsoleLauncher',
        args: ['--select-class=com.example.A'],
        launcherJar: '/home/u/launcher.jar',
        projectName: 'module',
        originSource: 'src/com/example/A.java',
      },
      'p1|java|A',
    );

    expect(request.projectId).toBe('p1');
    expect(request.worktreePath).toBe('/repo');
    expect(request.originSource).toBe('src/com/example/A.java');
    expect(request.submissionKey).toBe('p1|java|A');
    expect(request.target).toEqual({
      kind: 'java',
      probeClass: 'com.example.A',
      cwd: '/repo/module',
      testName: 'Debug test: com.example.A',
      mainClass: 'org.junit.platform.console.ConsoleLauncher',
      args: ['--select-class=com.example.A'],
      launcherJar: '/home/u/launcher.jar',
      projectName: 'module',
    });
    expect(request).not.toHaveProperty('program');
    expect(request.target).not.toHaveProperty('classpath');
  });
});
