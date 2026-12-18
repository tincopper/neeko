/**
 * runner 域的跨 feature 公开面（门面）。
 *
 * 通道约束：`runner` 已在 `.eslintrc.cjs` 的 `FEATURE_DIRS` 中（方案 B 阶段 5），防火墙
 * 只放行跨 feature 导入 `index / store / types / api` 四类路径 —— 深导
 * `@/features/runner/languages/...`、`@/features/runner/exec/...` 会被 lint 拦死。
 * 因此**本文件就是 editor 等域获取 runner 能力的唯一合法入口**。
 *
 * 组成：
 * - 公开组件（DebugRunButton / DebugPanel）—— app 层按需消费；
 * - 公开 hooks（useRunActions 等）—— editor 侧装配；
 * - **渲染能力（断点 gutter / 当前行高亮）不在此**：它们是 CodeMirror 渲染扩展，
 *   属 editor 概念，由 `features/editor` 门面导出（§10.2 边界原则）。
 *
 * 另导出 editor 渲染层消费的数据/类型符号：
 * `RunTarget` / `LspRunnable` / `TestCaseInfo` / `LineTarget`（类型）、`isRunnableFile` /
 * `isTestCaseFile` / `capabilitiesFor` / `discoverRunTargets` / `hasMainEntries` /
 * `staticSubtestsForFile` / `targetLang` / `targetLine` / `lspKey`（纯函数谓词与派生）。
 * store（`useTestResultsStore` / 测试状态函数）是直导白名单面，**不经门面**，
 * 跨域消费一律 `from '@/features/runner/store/testResults'` 直导。
 */
export { useRunActions } from './hooks/useRunActions';
// #14 门控的唯一实现（纯函数）：editor 侧快照恢复等非 hook 场景也要用它，故进门面。
export { isSessionVisibleFor } from './sessionVisibility';
export { useVisibleDebugSession } from './hooks/useVisibleDebugSession';
export { useStopLocation } from './hooks/useStopLocation';
export type { StopLocationView } from './hooks/useStopLocation';
export { default as DebugRunButton } from './components/DebugRunButton';
export { default as DebugPanel } from './components/DebugPanel';
export type { LaunchConfig } from './types';
export type { RunTarget } from './runTarget';
// 运行目标运行态（gutter 执行按钮转圈/禁用）唯一判定：editor 只消费谓词与刷新签名，
// submissionKey 格式与两 store 的读取都封闭在本域内。
export { isRunTargetRunning, runningSignatureForFile } from './runTargetRunning';
export { targetLang, targetLine } from './runTarget';
export type { LanguageOverlay, LineTarget } from './languages/contract';
export type { TestCaseInfo } from './syntax/contract';
export {
  capabilitiesFor,
  caseOverlaysFor,
  discoverRunTargets,
  hasMainEntries,
  isRunnableFile,
  isTestCaseFile,
} from './languages';
export { overlayKey, overlayProviderFor } from './languages';
// 行号索引（`syntax/lezer`）：editor 域的行号/位置换算与 runner 的发现路径必须是
// **同一份实现**（O(n) 建一次 + O(log n) 查询）。`syntax/lezer` 是深导路径，
// 防火墙不允许，故经门面公开。runner 不反向依赖 editor，无环。
export { createLineLookup, createLineStarts } from './syntax/lezer';
