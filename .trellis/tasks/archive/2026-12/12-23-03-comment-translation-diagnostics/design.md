# Design：失败诊断详情

> 跨子任务总设计见父任务 `design.md` §5；本文件记录本子任务落点。

## 1. 类型与纯函数（新文件 `comment/failureDetails.ts`）

```ts
export type FailureKind = 'validation' | 'transport';

export interface FailureDetail {
  address: string;
  /** 失败段原文（送翻文本） */
  source: string;
  kind: FailureKind;
  reason: string;
  /** 原始模型响应摘要（截断）；transport 失败可为 undefined */
  rawResponse?: string;
  /** 尝试次数：1 = 首次；2 = strict 重试后仍失败 */
  attempts: number;
  /** transport 错误 stack（可选） */
  errorStack?: string;
}

export interface CommentFailureDetail extends FailureDetail {
  groupKey: number;
  fromLine: number;
  toLine: number;
}

export const MAX_RAW_RESPONSE_CHARS = 2000;

export function truncateDiagnosticText(raw: string, max?: number): string;
```

- `truncateDiagnosticText`：长度 ≤ max 原样返回；超长保留头部并追加 `…[truncated N chars]`（或保留头尾，实现确定且可测）。
- `FailureKind` 移到此处，`translateSegments.ts` re-export 以保持现有 import 路径兼容。
- 不把诊断逻辑塞进 `verifyComment` / `commentAddress` 等既有纯函数模块。

## 2. 引擎（`comment/translateSegments.ts`）

- `TranslateSegmentsResult` 增加 `failures: FailureDetail[]`。
- `SegmentOutcome`（子任务 1 已引入）失败分支携带 `rawResponse?`、`attempts?`。
- 内部维护 `failureDetails = new Map<string, FailureDetail>()`：
  - **validation 失败**：`acceptBatch` 接收原始响应 `raw` 与 `attempt`（1 或 2）；失败时记录/更新：
    ```ts
    failureDetails.set(segment.address, {
      address, source: segment.text, kind: 'validation',
      reason, rawResponse: truncateDiagnosticText(raw), attempts: attempt,
    });
    ```
  - **strict 重试成功**：`acceptBatch` 接受时删除 `failureReasons/failureKinds/failedSet/failureDetails` 中该 address，保证 successes 不残留失败。
  - **strict 重试仍失败**：`attempts=2`，`rawResponse` 取重试响应，`reason` 取重试失败原因（保持与 `failureReasons` 一致）。
  - **strict 重试抛错（transport）**：保持首次 validation 失败原因与 raw，`attempts=2`（可选 `errorStack` 记录重试错误）；不把 kind 改成 transport（保留可单组重试语义）。
  - **transport 失败**：批异常 catch 中对批内每段记录 `{kind:'transport', reason: error.message, errorStack: error.stack, attempts:1}`；rawResponse 不填。
  - 最终 `failures` 按 `failedSet`/`failureDetails` 的首次失败顺序输出（去重）。
- 批结束产出 `SegmentOutcome` 时携带对应 `rawResponse/attempts/errorStack`。
- `cacheOnly` 模式不产生 failures。

## 3. 控制器（`comment/useCommentTranslation.ts`）

- `CommentTranslationResult` 增加 `failures: CommentFailureDetail[]`。
- 引擎返回后，将每个 `FailureDetail` 映射到所属组：遍历 `plans` 中 `plan.addresses`（address → segment），得到 `groupKey = plan.group.startLine`、`fromLine = group.startLine`、`toLine = group.endLine`；同一 address 被多组共享时每个组各产一条（UI 可按组定位）；未命中 plan 的 address 丢弃（理论上不会出现）。
- 保持 `failureReasons` / `failureKinds` / `failedAddresses` 现有填充与 `entries[].reason/failureKind` 行为不变；失败组 entry 仍只在组 settled 后产出（渐进语义）。
- `empty()` 返回 `failures: []`；`cacheOnly` 同样返回空 failures。

## 4. 诊断模块与日志（`hooks/commentTranslationDiagnostics.ts`）

```ts
export interface CommentTranslationDiagnosticReport {
  timestamp: string;            // ISO
  filePath: string;
  targetLanguage: string;
  agentId: string;
  modelId: string | null;
  profile: string;              // COMMENT_TRANSLATION_PROFILE
  failures: CommentFailureDetail[];
}

export function buildDiagnosticReport(input: {
  filePath: string; targetLanguage: string; agentId: string; modelId?: string | null;
  failures: readonly CommentFailureDetail[]; now?: Date;
}): CommentTranslationDiagnosticReport;

export function formatDiagnosticReport(report: CommentTranslationDiagnosticReport): string;
export function logDiagnosticReport(report: CommentTranslationDiagnosticReport): void;
```

- `buildDiagnosticReport`：填充 `profile: COMMENT_TRANSLATION_PROFILE`、`timestamp`（可注入 `now` 便于测试）。
- `formatDiagnosticReport`：可读 + 可复制的结构化文本（JSON pretty 或分段文本；必须包含 filePath、targetLanguage、agentId/modelId、profile、每条失败 groupKey/fromLine/toLine/source/kind/reason/rawResponse/attempts）。
- `logDiagnosticReport`：`failures.length === 0` 时直接 return；否则 `console.error('[CommentTranslation] 翻译失败诊断', report)`（单一日志副作用点，便于测试 spy）。
- 保留 `commentTranslationFailures.ts` 的 `summarizeTransportFailures` / `notifyTransportFailures` 不变；hook 在 run 结束同时调用通知与诊断日志。

## 5. Hook 与 UI

### `useCommentTranslateActions.ts`

- `CommentTranslateState` 增加：
  ```ts
  failures: CommentFailureDetail[];
  failureReport: CommentTranslationDiagnosticReport | null;
  ```
  初始为空；`run`/`runRange` 开始时可清空旧报告；结束时（含部分失败）构建 report、调用 `logDiagnosticReport`、`setState` 写入 `failures` / `failureReport`。
- `catch` 异常保持 console.error；不伪造 `failureReport`（或可选记录编程错误日志）。
- 恢复（子任务 2）不覆盖已有 failureReport（恢复无失败）；开始新翻译时清空旧报告避免误导。
- 注意保持 `useCommentTranslateActions.ts` 体积可控；report 构造/格式化全在新文件。

### `CommentTranslationButton.tsx`

- 增加 `dialogOpen` state；`failed > 0 && !running` 时在翻译按钮旁渲染失败详情入口（小按钮/徽标，`aria-label="查看翻译失败详情"`，title 含失败数），点击 `setDialogOpen(true)`。
- 主按钮行为/aria-label/title（含失败数）保持不变；`entryWiring.test.ts` 对 `actions.start()/actions.stop()/supported/commentAutoWarm/lastWarmedFileRef/config.translation` 的断言保持。
- 渲染 `CommentTranslationFailureDialog`（仅当 `dialogOpen` 时打开），传入 `report` / `failures`。
- 现有测试 mock state 未含 `failures` 时用可选兜底（`actions.state.failures ?? []`）；更新 `CommentTranslationButton.test.tsx` 的失败数 tooltip 用例避免 `getByRole('button')` 多按钮冲突。

### `CommentTranslationFailureDialog.tsx`（新文件）

- 使用 `@/ui` 的 `Dialog` / `DialogContent` / `DialogHeader` / `DialogTitle` / `DialogDescription` / `DialogFooter`；受控 `open` / `onOpenChange`。
- 内容：
  - 上下文行：文件路径、目标语言、agentId / modelId、profile、时间。
  - 失败列表：每条显示组行范围（`L{fromLine}-{toLine}`）、类型标签（校验失败 / 传输失败）、`attempts`、原因、原文（`<pre>` 等宽可滚动）、原始响应摘要（有则显示，可折叠或滚动）、`errorStack`（有则显示）。
  - 底部：`复制全部诊断`（`navigator.clipboard.writeText(formatDiagnosticReport(report))`；成功显示「已复制」，失败显示错误文案/反馈）、`关闭`。
  - 单条复制可选（优先全部复制，满足可复制排查）。
- 无 report / failures 为空时仍可安全渲染空态（通常不会打开）。

## 6. 测试计划

- `failureDetails.test.ts`（node）：截断边界（等于/小于/大于上限、标记文案）。
- `translateSegments.test.ts`：
  - validation 失败 → `failures[0]` 含 source/kind/reason/rawResponse/attempts=1；
  - strict 重试成功 → 无失败记录；重试仍失败 → attempts=2、raw 为第二次响应；
  - transport 失败 → kind=transport、reason 错误消息、errorStack（若 Error）；
  - `failureReasons/failureKinds/failedAddresses` 兼容字段仍正确。
- `useCommentTranslation.test.ts`：`failures` 含 groupKey/fromLine/toLine/source/rawResponse；`cacheOnly` 空 failures。
- `commentTranslationDiagnostics.test.ts`：build/format 包含全部上下文与失败字段；无失败 log 不调用 `console.error`，有失败调用一次并含 report。
- `CommentTranslationFailureDialog.test.tsx`：渲染上下文/列表字段、复制成功调用 clipboard 并反馈、复制失败反馈、关闭回调。
- `CommentTranslationButton.test.tsx`：failed>0 空闲显示失败入口并打开对话框；running 或无失败不显示；原主按钮行为/门控不变。
- 既有 `commentTranslationFailures.test.ts` / `commentView.test.ts` 不回退。

## 7. 风险与取舍

- rawResponse 截断上限 2000 字符，避免 UI/日志/复制体积失控；原文 source 已是注释段文本，通常较短。
- 严格重试失败原因取第二次响应，attempts=2；不保留每次尝试的完整历史（足够定位，不膨胀类型/UI）。
- 诊断只保存在当前 hook 会话（不写盘、不新增持久化）；切 tab 后需重新翻译才重新产生失败报告，符合当前失败 chip 的生命周期。
- 日志只在失败时输出，避免正常翻译刷控制台；测试用 spy 断言。
