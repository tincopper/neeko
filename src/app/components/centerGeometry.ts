/**
 * 中心区「工作区 │ 看板」的**几何判据**（唯一表达点）。
 *
 * # 为什么抽成纯函数
 *
 * 铺满/还原引入后，`tasksOwnsCenter` 与 `tasksInSplit` 是两条必须**互斥**的布尔：
 * 分栏右格在铺满时若仍挂载，就会有**两份 Tasks 子树**同时订阅数据与面板内快捷键，
 * 而隐藏那一份的行为在 DevTools 里完全看不出来。两条布尔各写一次时，这条不变量只存在于
 * 注释里；收成一个函数后，它由类型与单测共同钉住。
 *
 * # 三个输出各自回答一个问题
 *
 * | 输出 | 问题 |
 * | --- | --- |
 * | `tasksOwnsCenter` | 整条分栏要不要让位（`hidden`）？ |
 * | `tasksInSplit` | 分栏右格要不要挂 Tasks？ |
 * | `canMaximizeTasks` | 要不要显示铺满/还原入口？ |
 */
export interface CenterGeometryInput {
  /** Tasks 视图是否在前台（`appView === 'tasks'`）。 */
  tasksActive: boolean;
  /** 工作区是否有**真内容**（凭据页 / 编辑器终端）；填充态（引导页 / 欢迎页）为 `false`。 */
  hasRealContent: boolean;
  /** 用户是否主动选择铺满（全局机器级偏好）。 */
  tasksMaximized: boolean;
}

export interface CenterGeometry {
  /**
   * 整条中心分栏让位（`hidden`，`ProjectView` 保持挂载），Tasks 以全宽容器顶上。
   *
   * 两个来源共用同一条路径：用户选择铺满，或工作区只剩填充态。
   */
  tasksOwnsCenter: boolean;
  /**
   * 分栏右格挂载 Tasks。
   *
   * **必须**排除铺满态 —— 否则会有两份 Tasks 子树同时在场。
   */
  tasksInSplit: boolean;
  /**
   * 是否显示铺满/还原入口。
   *
   * 工作区无真内容时看板已自动全宽，切换入口没有意义。
   */
  canMaximizeTasks: boolean;
}

/** 四态矩阵的唯一实现；`AppCenter` 只消费它的输出。 */
export function centerGeometryOf({
  tasksActive,
  hasRealContent,
  tasksMaximized,
}: CenterGeometryInput): CenterGeometry {
  return {
    tasksOwnsCenter: tasksActive && (tasksMaximized || !hasRealContent),
    tasksInSplit: tasksActive && hasRealContent && !tasksMaximized,
    canMaximizeTasks: tasksActive && hasRealContent,
  };
}
