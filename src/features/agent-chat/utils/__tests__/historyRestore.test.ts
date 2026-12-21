// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { ModelInfo } from '@/features/agent/api/agentApi';

import { matchModel, resolveRestoreModel } from '../historyRestore';

const model = (id: string, group?: string): ModelInfo => ({
  id,
  name: id,
  group,
});

describe('matchHistoryModel — 历史会话的 model 字符串匹配到 ModelInfo', () => {
  it('providerID/modelID 复合格式优先按复合键精确匹配', () => {
    const models = [model('kimi-k2', 'coding-plan'), model('gpt-5', 'openai')];
    expect(matchModel(models, 'coding-plan/kimi-k2')?.id).toBe('kimi-k2');
    expect(matchModel(models, 'openai/gpt-5')?.id).toBe('gpt-5');
  });

  it('裸 modelID 回退为单段精确匹配', () => {
    const models = [model('kimi-k2', 'coding-plan'), model('gpt-5', 'openai')];
    expect(matchModel(models, 'gpt-5')?.id).toBe('gpt-5');
  });

  it('provider/model 完整身份优先精确匹配同名模型的正确 provider', () => {
    const models = [
      model('opencode/mimo-v2.6-flash-free'),
      model('mimo-v2.6-flash-free', 'other-provider'),
    ];
    expect(matchModel(models, 'opencode/mimo-v2.6-flash-free')?.id).toBe(
      'opencode/mimo-v2.6-flash-free',
    );
  });

  it('旧的裸 model id 仅在唯一候选时回落匹配', () => {
    expect(matchModel([model('opencode/mimo-v2.6-flash-free')], 'mimo-v2.6-flash-free')?.id).toBe(
      'opencode/mimo-v2.6-flash-free',
    );
    expect(
      matchModel(
        [model('opencode/mimo-v2.6-flash-free'), model('other/mimo-v2.6-flash-free')],
        'mimo-v2.6-flash-free',
      ),
    ).toBeUndefined();
  });

  it('无匹配返回 undefined（调用方回落当前可用模型）', () => {
    const models = [model('coding-plan/kimi-k2')];
    expect(matchModel(models, 'unknown/model')).toBeUndefined();
    expect(matchModel([], 'a/b')).toBeUndefined();
  });
});

describe('resolveRestoreModel — 恢复会话的目标模型', () => {
  it('历史模型匹配成功时优先沿用历史模型', () => {
    const models = [model('provider/a'), model('provider/b')];
    expect(resolveRestoreModel(models, 'provider/b')?.id).toBe('provider/b');
  });

  it('历史模型缺失或不可用时回落当前目录首项', () => {
    const models = [model('provider/current'), model('provider/other')];
    expect(resolveRestoreModel(models, undefined)?.id).toBe('provider/current');
    expect(resolveRestoreModel(models, 'retired/model')?.id).toBe('provider/current');
  });

  it('目录为空时返回 undefined（交由 agent 原生默认模型）', () => {
    expect(resolveRestoreModel([], 'provider/a')).toBeUndefined();
  });
});
