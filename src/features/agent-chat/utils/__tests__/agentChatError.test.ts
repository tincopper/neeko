// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { formatAgentChatError } from '../agentChatError';

describe('formatAgentChatError', () => {
  it('turns provider balance errors into an actionable model-switch message', () => {
    const raw =
      '402: {"message":"Insufficient Balance (request_id: abc)","type":"insufficient_balance_error","code":"insufficient_balance_error"}';

    expect(formatAgentChatError(raw)).toBe('当前模型余额不足，请切换模型后重试。');
  });

  it('recognizes the balance error even when it is nested or differently cased', () => {
    expect(formatAgentChatError('provider returned INSUFFICIENT_BALANCE_ERROR')).toBe(
      '当前模型余额不足，请切换模型后重试。',
    );
  });

  it('keeps unrelated provider errors unchanged', () => {
    const raw = 'model not found';
    expect(formatAgentChatError(raw)).toBe(raw);
  });
});
