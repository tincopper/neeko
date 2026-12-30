// @vitest-environment node
/**
 * `lspKnownNoise` 纯函数层：已知上游噪音的匹配与解释文案。
 *
 * 断言集中在三件事上，都是 PRD 里的硬要求：
 * 1. **保守匹配**：指纹全命中（AND）才算命中，形似但不同的行不得误命中；
 * 2. **原文不丢**：命中结果携带原始行，解释是**追加**而非替换；
 * 3. **影响判定显式**：`none` 必须说「不影响编辑与调试」，`possible` 不得被说成「无影响」。
 */
import { describe, expect, it } from 'vitest';

import {
  formatKnownNoiseNote,
  KNOWN_NOISE_PATTERNS,
  matchKnownNoise,
} from '@/shared/utils/lspKnownNoise';

/** 事故原文（2026-12-08，hodor-register-embedded）。 */
const CODE_964_LINE =
  'Java Model Exception: Error in Java Model (code 964): Cannot nest ' +
  "'hodor-register-embedded/target/generated-sources/annotations' inside " +
  "'hodor-register-embedded/target/generated-sources'. To enable the nesting " +
  "exclude 'annotations/' from 'hodor-register-embedded/target/generated-sources'";

describe('matchKnownNoise — 保守匹配', () => {
  it('should_match_the_java_model_964_sample', () => {
    const match = matchKnownNoise(CODE_964_LINE);
    expect(match).not.toBeNull();
    expect(match?.pattern.id).toBe('jdt-nested-generated-source');
  });

  it('should_preserve_the_original_line_verbatim', () => {
    // 解释是**追加**而非替换：原文必须逐字保留
    expect(matchKnownNoise(CODE_964_LINE)?.line).toBe(CODE_964_LINE);
  });

  it('should_not_match_when_only_one_fingerprint_is_present', () => {
    // 只出现 "Cannot nest" 不足以定位（AND 语义）
    expect(matchKnownNoise('Cannot nest two if-lets in this function')).toBeNull();
    // 只出现 "generated-sources" 也不够（正常构建输出也会提到它）
    expect(matchKnownNoise('Wrote 42 files to target/generated-sources')).toBeNull();
  });

  it('should_not_match_other_java_model_errors', () => {
    // 别的 Java Model 错误码不是噪音，必须原样展示
    expect(
      matchKnownNoise('Java Model Exception: Error in Java Model (code 402): broken classpath'),
    ).toBeNull();
  });

  it('should_not_match_decompiler_engine_noise_not_covered_yet', () => {
    // 「Unable to simplify switch on enum」是另一类噪音；未入目录前**不**得被
    // code 964 的模式误吃（说明指纹足够紧）
    expect(matchKnownNoise('Unable to simplify switch on enum: const(1) not found')).toBeNull();
  });

  it('should_return_null_for_unrelated_lines', () => {
    expect(matchKnownNoise('LSP initialization: no response received')).toBeNull();
    expect(matchKnownNoise('')).toBeNull();
  });
});

describe('KNOWN_NOISE_PATTERNS — 目录是数据', () => {
  it('should_expose_every_pattern_with_the_required_fields', () => {
    // 新增模式只需加数据；缺任一必填字段会让解释不完整
    for (const pattern of KNOWN_NOISE_PATTERNS) {
      expect(pattern.id).toBeTruthy();
      expect(pattern.fingerprints.length).toBeGreaterThan(0);
      expect(pattern.explanation).toBeTruthy();
      expect(pattern.remedy).toBeTruthy();
      // 影响判定必须显式二态（不能只写「注意」）
      expect(['none', 'possible']).toContain(pattern.impact.kind);
      expect(pattern.impact.detail).toBeTruthy();
    }
  });

  it('should_keep_pattern_ids_unique', () => {
    const ids = KNOWN_NOISE_PATTERNS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('formatKnownNoiseNote — 解释文案', () => {
  it('should_say_it_does_not_affect_editing_when_impact_is_none', () => {
    const match = matchKnownNoise(CODE_964_LINE)!;
    const note = formatKnownNoiseNote(match);
    expect(note).toContain('不影响编辑与调试');
  });

  it('should_explain_cause_and_give_an_actionable_remedy', () => {
    const note = formatKnownNoiseNote(matchKnownNoise(CODE_964_LINE)!);
    expect(note).toContain('原因：');
    expect(note).toContain('修法：');
    // 修法必须是可执行方向（给目录名，而不是「请检查配置」这种空话）
    expect(note).toContain('generated-sources');
  });

  it('should_state_the_boundary_so_the_explanation_cannot_mislead', () => {
    const note = formatKnownNoiseNote(matchKnownNoise(CODE_964_LINE)!);
    expect(note).toContain('注意：');
    expect(note).toContain('MapStruct');
  });

  it('should_never_claim_neeko_will_modify_user_files', () => {
    const note = formatKnownNoiseNote(matchKnownNoise(CODE_964_LINE)!);
    // 「不改用户仓库」是硬边界：文案不得暗示自动修复
    expect(note).not.toContain('自动修复');
    expect(note).not.toContain('已为你');
  });

  it('should_label_possible_impact_distinctly_from_none', () => {
    const possible = formatKnownNoiseNote({
      line: 'x',
      pattern: {
        id: 'probe',
        fingerprints: ['x'],
        explanation: 'e',
        impact: { kind: 'possible', detail: '生成的 mapper 类不可见' },
        remedy: 'r',
      },
    });
    expect(possible).toContain('可能影响');
    expect(possible).not.toContain('不影响编辑与调试');
  });
});
