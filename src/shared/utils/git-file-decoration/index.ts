export { resolveDecoration } from './decoration';
export { resolveNodeStatus } from './nodeStatus';
export {
  HIGHLIGHTED_NAME_CLASS,
  statusLetterToChipClass,
  statusLetterToTextClass,
  statusToBadgePresentation,
  statusToNameColorClass,
} from './presentation';
export {
  addSummary,
  buildFileSummaryMap,
  buildFolderSummaryMap,
  collectCollapsedDirs,
  summaryToBadge,
  summaryToDotClass,
  summaryToLabelClass,
  zeroSummary,
} from './summary';
export type {
  BadgeLetter,
  Decoration,
  GitStatusSummary,
  NodeGitStatus,
  NodeStatusInputs,
  TrackedCounts,
} from './types';
