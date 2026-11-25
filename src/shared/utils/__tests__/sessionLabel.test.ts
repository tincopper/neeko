// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { fullSessionLabel, shortSessionLabel, stripSessionVerb } from '../sessionLabel';

describe('stripSessionVerb', () => {
  it('去掉标题已表达的动词前缀（大小写不敏感）', () => {
    expect(stripSessionVerb('Debug test: a')).toBe('test: a');
    expect(stripSessionVerb('Run main: b')).toBe('main: b');
    expect(stripSessionVerb('RUN test: c')).toBe('test: c');
  });

  it('无前缀时原样返回', () => {
    expect(stripSessionVerb('cfg')).toBe('cfg');
    expect(stripSessionVerb('')).toBe('');
  });
});

describe('fullSessionLabel — 下拉 / 悬停标题', () => {
  it('保留完整包/类/模块，只去掉动词前缀', () => {
    expect(fullSessionLabel('Debug test: com.acme.ArrayTest#test1')).toBe(
      'test: com.acme.ArrayTest#test1',
    );
    expect(fullSessionLabel('Run main: cmd/agent')).toBe('main: cmd/agent');
    expect(fullSessionLabel('Run test: neeko::parse_simple')).toBe('test: neeko::parse_simple');
  });
});

describe('shortSessionLabel — 徽标 / Console tab', () => {
  it('Java 用例：类简单名 + 方法（去掉包名与种类前缀）', () => {
    expect(shortSessionLabel('Debug test: com.tomgs.algorithm.array.ArrayTest#test1')).toBe(
      'ArrayTest#test1',
    );
    // Run 与 Debug 同一套投影：只有动词不同，短名必须一致。
    expect(shortSessionLabel('Run test: com.tomgs.algorithm.array.ArrayTest#test1')).toBe(
      'ArrayTest#test1',
    );
  });

  it('Java main：只留类简单名', () => {
    expect(shortSessionLabel('Run main: com.acme.App')).toBe('App');
  });

  it('Go 用例：只留方法名', () => {
    expect(shortSessionLabel('Run test: pkg/math.TestAdd')).toBe('TestAdd');
    expect(shortSessionLabel('Debug benchmark: pkg/math.BenchmarkAdd')).toBe('BenchmarkAdd');
  });

  it('Go main：只留包目录末段', () => {
    expect(shortSessionLabel('Run main: cmd/agent')).toBe('agent');
  });

  it('Rust：去掉 crate 作用域', () => {
    expect(shortSessionLabel('Run test: neeko::parse_simple')).toBe('parse_simple');
    expect(shortSessionLabel('Debug main: neeko')).toBe('neeko');
  });

  it('TS：去掉文件段（保留用例名）', () => {
    expect(shortSessionLabel('Run test: src/a.test.ts:adds')).toBe('adds');
  });

  it('嵌套 Java 类（$ 链）保留内层类名', () => {
    expect(shortSessionLabel('Debug test: com.acme.Outer$Inner#test1')).toBe('Inner#test1');
  });

  it('无前缀 / 空串不炸', () => {
    expect(shortSessionLabel('cfg')).toBe('cfg');
    expect(shortSessionLabel('')).toBe('');
    expect(shortSessionLabel('   ')).toBe('   ');
  });
});
