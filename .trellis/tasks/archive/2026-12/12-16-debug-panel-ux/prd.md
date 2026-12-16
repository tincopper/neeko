# Debug 功能优化：会话去重/删除、构建进度、Console 清理

## Goal

修复 Debug 面板的四个可用性问题：同一单元测试重跑后历史会话重复堆积、Rust/Go 无头构建期间无反馈且可重复触发、Debug Console 无法清空、执行历史会话无法删除。

## Requirements

1. **重复提交校验（替代“同名去重/覆盖上一轮”）**：同一目标（`submissionKey`）或同一 `configName`
   已有 live 会话 / 启动链在途时，拒绝本次提交且不触碰现有会话、console 与构建；历史终态会话
   不自动删除/覆盖（由用户手动删除）。
2. **构建期进度反馈**：Rust / Go 内联调试在无头构建（`cargo test --no-run` / `go test -c`）期间：
   - 打开 Debug 面板并切到 Console，显示"Building …"日志行；
   - 在面板头部下方展示不确定进度条 + 加载动画 + 文案 + 已用秒数；
   - 构建期间阻止同一项目再次发起调试（含并发点击 Debug / Rerun / 配置启动），构建结束（成功或失败）后清除进度态；
   - 构建成功后保留构建期日志并归入新建会话的 Console（不再被 `beginLaunch` 清空）。
   - 启动中（`launchingProjects`）同样显示进度条（"Starting debug session…"），覆盖 Java/JDTLS 等非无头构建链路。
3. **Console 清理**：Debug Console 有输出时提供 Clear 按钮，一键清空当前项目诊断、待并入的启动日志与当前选中会话的 console 行；不影响其他项目、其他会话或其他页签数据。清理后显示空态。
4. **终态粘滞（缺陷修复）**：单元测试进程快速退出后，Debug 会话必须收敛到终态（`Ended`），
   不得因握手尾部或迟到事件把状态写回 `Running`/`Stopped`。前端与后端都拒绝在终态后覆盖状态。
5. **重复执行防护与 Clear 布局**：
   - Clear 按钮不单独占一行，移入 Debug 面板标题栏（Console 页签且有输出时显示）；
   - Debug 启动链（保存前置 → 构建 → DAP 启动）项目级单飞 + 提交身份/同 configName live 校验：
     重复提交直接拒绝，不重复保存/构建/启动，不覆盖上一轮记录与日志；
   - 会话建立前到达的终态事件记墓碑、注册时落终态（修复「测试跑完仍 Running / 不退出」）；
   - sessionId 复用（终态→live）时重建 record。
6. **历史会话删除**：会话下拉列表中，终态（`Ended` / `Stopped`）会话项提供删除按钮，点击删除该条历史记录（不触发选中）；仍在运行的会话不可删除。删除当前选中的会话后，选择回退到剩余最新会话（无剩余则空）。

## Non-Goals

- 不持久化前端会话历史（保持现有内存态语义）。
- 不实现精确编译百分比（cargo / go test -c 无统一进度协议），采用不确定进度条 + 已用时间。
- 不改造 Java JDTLS 的 warming/unavailable 语义。

## Acceptance Criteria

- [x] 历史终态会话不被新一次运行覆盖/删除；重复提交（同 submissionKey 或同 configName 且 live）被拒绝并保持现有记录/日志不变。
- [x] 构建进行中：`buildProgressByProject[projectId]` 存在，面板显示进度条；重复调用 `runNativeDebug` 不产生第二次构建/第二次启动；构建完成或失败后进度态清除。
- [x] 构建成功后 `startWithConfig` 以 `reset: false` 启动，构建日志进入新会话 Console。
- [x] Console 页签点击 Clear 后：当前项目诊断为空、选中会话 `consoleLines` 为空、待并入 launch 日志为空；其他项目/会话数据保留；渲染空态。
- [x] 下拉列表中仅终态会话显示删除按钮；点击删除移除该会话并阻止选中传播；删除选中会话后选中态回退到剩余最新会话。
- [x] 快速退出（`exited`/`terminated` 早于握手收尾）的会话最终状态为 `terminated`；迟到 `continued`/`stopped` 不改变状态；前端忽略已终态会话的非终态状态更新。
- [x] Clear 按钮位于面板标题栏，不再出现单独工具条行。
- [x] 同一项目并发的重复 Debug 点击只产生一次 preflight/构建/启动；串行重跑的后续点击在旧会话结束后可独立构建；live 期间重复提交被拒绝。
- [x] 快速退出测试进程的 terminated 事件早于注册到达时仍落终态，UI 不会一直停在 Running。
- [x] `pnpm check:quick` 通过（含新增/更新的单测与静态检查）。
