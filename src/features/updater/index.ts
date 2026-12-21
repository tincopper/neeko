// 更新域对外门面：只导出组合根消费的公开组件与 hook（store/内部组件不走门面）。
export { UpdateTitleButton } from './components/UpdateTitleButton';
export { UpdateSection } from './components/UpdateSection';
export { useUpdaterBridge } from './hooks/useUpdaterBridge';
export { useAutoUpdateCheck } from './hooks/useAutoUpdateCheck';
