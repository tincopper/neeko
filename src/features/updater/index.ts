// 更新域对外门面：只导出公开组件与 hook（store/内部工具不走门面）。
export { UpdateTitleButton } from './components/UpdateTitleButton';
export { UpdateSection } from './components/UpdateSection';
export { UpdateDialog } from './components/UpdateDialog';
export { useUpdater } from './hooks/useUpdater';
export { useUpdaterBridge } from './hooks/useUpdaterBridge';
export { useAutoUpdateCheck } from './hooks/useAutoUpdateCheck';
export { shouldShowIndicator, downloadPercent, isBusy } from './model/notifyPolicy';
export type { UpdateStatus, ReleaseInfo, InstallMode, Changelog } from './types';
