/** 用户可执行的错误提示转换；协议原文仍保留在后端日志中。 */
export function formatAgentChatError(message: string): string {
  if (/insufficient[_ ]balance[_ ]error|insufficient balance/i.test(message)) {
    return '当前模型余额不足，请切换模型后重试。';
  }
  return message;
}
