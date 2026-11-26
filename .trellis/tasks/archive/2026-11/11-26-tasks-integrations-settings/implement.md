# Tasks Integrations Settings 实施计划

## Phase 1：共享能力与导航

- [x] 检查 Settings / work-items 的导入防火墙，确定 provider preference 的最小公开入口。
- [x] 抽取或公开 GitHub CLI probe，使 Tasks 与 Integrations 使用同一套安装/登录状态和错误文案；Settings probe 不调用 `listPrs`。
- [x] 在 `components/constants.ts` 增加 `integrations` 导航类型和导航项。
- [x] 在 `SettingsView.tsx` 接入 `IntegrationsPanel`，保持 active nav、搜索、返回和项目导航行为。

## Phase 2：Integrations UI

- [x] 新增 `IntegrationsPanel.tsx`。
- [x] 实现 Local Provider 卡片：Built-in、Always available、能力说明、无假操作按钮。
- [x] 实现 GitHub Provider 卡片：checking / blocked / ready 三态、可见原因、项目上下文、Tasks 开关。
- [x] 对无项目、非 GitHub 项目、缺少 git 信息分别提供诚实状态；禁止猜 owner/repo 或渲染不存在的绑定。
- [x] 明确说明本期仅支持 Local 与 GitHub PR，不渲染 GitLab/Linear/Jira 的连接卡片。

## Phase 3：测试与收尾

- [x] 先写/补组件测试：导航可见、Local 卡片、GitHub 三态、blocked 原因、开关共享 key、无项目/非 GitHub 项目无列表请求。
- [x] 运行 Integrations/Settings/Tasks 相关 Vitest 测试，修复回归。
- [x] 运行一次 `pnpm check:quick` 作为收尾质量门禁。
- [x] 更新父任务或子任务进度记录，记录真实完成范围与未实现的凭据/Provider 能力。
- [ ] 不主动提交代码；完成后由用户决定提交。

## 风险与回滚点

- 共享 probe 抽取若影响 `useGithubPrs`，先保留原 hook 的外部行为和测试，再接 Settings；出现回归时可回滚为最小共享函数改动。
- Settings 不新增后端命令；如果项目上下文不足，只展示项目名/路径和“不支持绑定”的说明，不通过猜测补齐远端信息。
- `providerPreference` 的 key 必须继续是 `neeko.work-items.githubProvider`，不能改名或复制。

## 验证命令

```bash
pnpm vitest run src/features/settings/components/__tests__/IntegrationsPanel.test.tsx src/features/settings/components/__tests__/SettingsPanel.test.tsx src/features/work-items
pnpm check:quick
```
