// @vitest-environment node
/**
 * `lspServerSettings` 纯函数层：spec 表 ↔ 配置树 ↔ 推送载荷。
 *
 * 断言的核心是**单一事实源**：写进 `lsp.serverSettings` 的路径与推给服务器的路径
 * 必须逐字一致。历史缺陷正是两者各用一套键（面板写 `includeDecompiledReferences`、
 * 后端读 `projectSettings`），用户的改动永远进不了会话，而两侧各自都「自洽」。
 */
import { describe, expect, it } from 'vitest';

import {
  LSP_SERVER_SETTING_SPECS,
  readSpecValue,
  specChangePayload,
  writeSpecValue,
  type LspServerSettingSpec,
} from '../lspServerSettings';

const JAVA_SPEC = LSP_SERVER_SETTING_SPECS.find(
  (s) => s.id === 'java.references.includeDecompiledSources',
);

function spec(overrides: Partial<LspServerSettingSpec> = {}): LspServerSettingSpec {
  return {
    id: 'test',
    languageId: 'java',
    path: ['a', 'b'],
    label: 'L',
    description: 'D',
    defaultValue: false,
    ...overrides,
  };
}

describe('LSP_SERVER_SETTING_SPECS — 目录是数据', () => {
  it('should_declare_the_java_decompiled_references_switch', () => {
    expect(JAVA_SPEC).toBeDefined();
    // 路径必须与 jdtls 的真实设置键一致（去掉语言根）
    expect(JAVA_SPEC?.path).toEqual(['references', 'includeDecompiledSources']);
    // 默认值必须与插件默认同值，否则面板显示「开」而服务器实际是「关」
    expect(JAVA_SPEC?.defaultValue).toBe(false);
  });

  it('should_keep_ids_unique', () => {
    const ids = LSP_SERVER_SETTING_SPECS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('should_give_every_spec_a_non_empty_path', () => {
    for (const s of LSP_SERVER_SETTING_SPECS) {
      expect(s.path.length).toBeGreaterThan(0);
      expect(s.label).toBeTruthy();
      expect(s.description).toBeTruthy();
    }
  });
});

describe('readSpecValue', () => {
  it('should_return_default_when_unconfigured', () => {
    expect(readSpecValue(undefined, spec())).toBe(false);
    expect(readSpecValue({}, spec())).toBe(false);
    expect(readSpecValue({ java: {} }, spec({ defaultValue: true }))).toBe(true);
  });

  it('should_read_a_nested_boolean', () => {
    expect(readSpecValue({ java: { a: { b: true } } }, spec())).toBe(true);
    expect(readSpecValue({ java: { a: { b: false } } }, spec({ defaultValue: true }))).toBe(false);
  });

  it('should_fall_back_when_the_value_is_not_a_boolean', () => {
    // 手改 config.json 会出现的任意形状：不得当成布尔值渲染
    expect(readSpecValue({ java: { a: { b: 'yes' } } }, spec())).toBe(false);
    expect(readSpecValue({ java: { a: 'not-an-object' } }, spec())).toBe(false);
  });
});

describe('writeSpecValue', () => {
  it('should_write_at_the_declared_path', () => {
    expect(writeSpecValue(undefined, spec(), true)).toEqual({ java: { a: { b: true } } });
  });

  it('should_preserve_sibling_keys', () => {
    const before = { java: { a: { b: false, keep: 1 } }, rust: { x: 2 } };
    const after = writeSpecValue(before, spec(), true);
    expect(after).toEqual({ java: { a: { b: true, keep: 1 } }, rust: { x: 2 } });
  });

  it('should_not_mutate_the_input', () => {
    const before = { java: { a: { b: false } } };
    const snapshot = JSON.parse(JSON.stringify(before)) as typeof before;
    writeSpecValue(before, spec(), true);
    // 就地改会让旧 config 快照与新 config 共享同一棵子树（React 引用比较随之失真）
    expect(before).toEqual(snapshot);
  });
});

describe('specChangePayload — 与落盘同路径（单一事实源）', () => {
  it('should_derive_the_payload_from_the_same_path_as_persistence', () => {
    const s = spec();
    const persisted = writeSpecValue({}, s, true);
    expect(specChangePayload(s, true)).toEqual(persisted);
  });

  it('should_scope_the_payload_to_the_language_root', () => {
    // 推给后端的载荷以语言 id 为根（服务器设置树的约定）
    expect(specChangePayload(spec(), true)).toEqual({ java: { a: { b: true } } });
  });

  it('should_match_the_backend_key_for_the_java_switch', () => {
    expect(specChangePayload(JAVA_SPEC as LspServerSettingSpec, true)).toEqual({
      java: { references: { includeDecompiledSources: true } },
    });
  });
});
