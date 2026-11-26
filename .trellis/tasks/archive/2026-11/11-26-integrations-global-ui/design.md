# 全局 Integrations UI 技术设计

## 组件边界

`IntegrationsPanel` 不读取 `useProjectStore`，签名无 props 或只接收稳定的全局 Provider controller：

```tsx
function IntegrationsPanel(): React.ReactElement;
```

Provider 数据由 `useIntegrations` 组合 hook 读取 GitHub/GitLab/Linear/Local status；组件只渲染统一行结构和 dispatch 回调。

## 视觉结构

```text
Integrations
  Manage external providers used by Tasks.
  Built-in providers
    Local Tasks row
  External providers
    GitHub row + expandable details
    GitLab row + expandable details
    Linear row + expandable details/token form
```

使用 `bg-bg-secondary/tertiary`、`border-border`、现有 Button/Switch/Input/Separator；状态 badge 使用状态文本与主题语义色。卡片内部行之间用 separator，操作区固定在右侧，窄宽度允许换行。

## Provider 状态

- Local：静态 connected/built-in。
- GitHub：复用 `probeGithubCli`；开关写共享偏好。
- GitLab：调用 `gitlab_probe`；Check again 触发刷新；只显示 glab login 指引。
- Linear：调用 `linear_status`；Connect/Update 打开 token 输入，提交调用 `linear_connect`；成功或失败后清空 token；Disconnect 调用 `linear_disconnect`。

Provider 列表不得包含 project name/path/repository/binding。Jira/Bitbucket 不渲染。

## Tasks 接线

新增 `TaskSource = 'gitlab' | 'linear'`，Provider registry/list 负责聚合。Board/List/Detail 继续只消费统一 `TaskItem`。GitLab list 需要当前 Workspace，由 Tasks hook 传入；Linear list 是账户级 query。Integrations 不请求列表。

## 测试

- `IntegrationsPanel` 在项目 store 改变时不随项目上下文变化；真实 Settings sidebar 导航。
- 四 Provider 行顺序、状态 badge、真实动作可访问名。
- GitLab blocked/ready 不发列表请求。
- Linear token 输入成功/失败后 DOM 清空，token 不进入 localStorage/store/错误展示。
- Settings/Tasks provider registry 接线测试。
