/** 后台刷新失败只记日志（不阻塞当前交互），供各 slice 共用。 */
export function catchAndLog(promise: Promise<void>, context: string): Promise<void> {
  return promise.catch((error) => {
    console.error(`[skillStore] ${context}:`, error);
  });
}

export function runBackground(promise: Promise<void>, context: string): void {
  void catchAndLog(promise, context);
}
