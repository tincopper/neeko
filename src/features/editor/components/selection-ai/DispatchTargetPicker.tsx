import React from 'react';

import { useAgentModels } from '@/features/agent';
import { useAgentStore } from '@/shared/store/agentStore';
import { isChatEnabled, type AgentConfig } from '@/shared/types/agent';
import { modelKeyOf } from '@/shared/utils/modelTarget';

import type { AiDispatchTarget } from '../../selection-ai/dispatchTarget';

/** 目标 → `<option>` 值（tab 类带 id；新建类只有种类）。 */
export function encodeDispatchTarget(target: AiDispatchTarget): string {
  switch (target.kind) {
    case 'cli-terminal':
      return `cli:${target.tabId}`;
    case 'chat-tab':
      return `chat:${target.tabId}`;
    case 'new-chat':
      return 'new-chat';
    case 'new-cli':
      return 'new-cli';
  }
}

/**
 * 反解 `<option>` 值。新建 Chat / 新建终端无法从字符串恢复 Agent 与模型 ——
 * 它们由候选里的默认值补齐（见 `resolveTargetValue`）。
 */
function decodeDispatchTarget(value: string): AiDispatchTarget | null {
  if (value === 'new-chat') return { kind: 'new-chat', agentId: '', modelId: null };
  if (value === 'new-cli') return { kind: 'new-cli', agentId: '' };
  if (value.startsWith('cli:')) return { kind: 'cli-terminal', tabId: value.slice(4) };
  if (value.startsWith('chat:')) return { kind: 'chat-tab', tabId: value.slice(5) };
  return null;
}

/** 目标选择器：分组列出候选；按目标种类显示 Agent / 模型。 */
export interface DispatchTargetPickerProps {
  targets: AiDispatchTarget[];
  value: AiDispatchTarget;
  onChange: (target: AiDispatchTarget) => void;
  labelOf: (target: AiDispatchTarget) => string;
}

const selectClass =
  'h-7 min-w-0 rounded bg-bg-primary border border-border px-1.5 text-xs text-text-primary outline-none focus:border-accent-blue';

/** 切换目标时，新建类沿用候选里的默认 Agent / 模型。 */
function resolveTargetValue(value: string, targets: AiDispatchTarget[]): AiDispatchTarget | null {
  const decoded = decodeDispatchTarget(value);
  if (!decoded) return null;
  if (decoded.kind === 'new-chat') {
    return (
      targets.find(
        (t): t is Extract<AiDispatchTarget, { kind: 'new-chat' }> => t.kind === 'new-chat',
      ) ?? decoded
    );
  }
  if (decoded.kind === 'new-cli') {
    return (
      targets.find(
        (t): t is Extract<AiDispatchTarget, { kind: 'new-cli' }> => t.kind === 'new-cli',
      ) ?? decoded
    );
  }
  return decoded;
}

function groupOptions(
  targets: AiDispatchTarget[],
  kinds: AiDispatchTarget['kind'][],
  labelOf: (target: AiDispatchTarget) => string,
) {
  return targets.flatMap((target) => {
    if (!kinds.includes(target.kind)) return [];
    return [
      <option key={encodeDispatchTarget(target)} value={encodeDispatchTarget(target)}>
        {labelOf(target)}
      </option>,
    ];
  });
}

const DispatchTargetPicker: React.FC<DispatchTargetPickerProps> = ({
  targets,
  value,
  onChange,
  labelOf,
}) => {
  const agents = useAgentStore((s) => s.agents) ?? [];
  const chatAgents = agents.filter((a) => a.enabled && isChatEnabled(a));
  const cliAgents = agents.filter((a) => a.enabled && Boolean(a.command));

  const isNewChat = value.kind === 'new-chat';
  const isNewCli = value.kind === 'new-cli';
  const modelAgentId = isNewChat ? value.agentId || null : null;
  const models = useAgentModels(modelAgentId);

  const handleTargetChange = (raw: string) => {
    const next = resolveTargetValue(raw, targets);
    if (next) onChange(next);
  };

  const handleAgentChange = (agentId: string) => {
    if (isNewChat) onChange({ kind: 'new-chat', agentId, modelId: null });
    else if (isNewCli) onChange({ kind: 'new-cli', agentId });
  };

  const renderModelControl = () => {
    if (!isNewChat) return null;
    if (!value.agentId) {
      return (
        <span className="text-[0.72em] text-text-muted">Select an agent to choose a model</span>
      );
    }

    switch (models.state.kind) {
      case 'loading':
        return <span className="text-[0.72em] text-text-muted">Loading models…</span>;
      case 'session-scoped':
        return (
          <span className="text-[0.72em] text-text-muted">
            Models are chosen in the chat session
          </span>
        );
      case 'unsupported':
        return (
          <span className="text-[0.72em] text-text-muted">
            This agent does not support model selection
          </span>
        );
      case 'error':
        return (
          <span className="flex items-center gap-1.5" role="alert">
            <span className="text-[0.72em] text-accent-red">{models.state.message}</span>
            <button
              className="text-[0.72em] underline hover:text-text-primary"
              onClick={models.reload}
            >
              Retry
            </button>
          </span>
        );
      case 'available':
        return (
          <label className="flex items-center gap-1.5 text-[0.72em] text-text-muted">
            Model
            <select
              aria-label="Model"
              className={selectClass}
              value={value.modelId ?? ''}
              onChange={(e) =>
                onChange({
                  kind: 'new-chat',
                  agentId: value.agentId,
                  modelId: e.target.value || null,
                })
              }
            >
              <option value="">Default model</option>
              {models.models.map((m) => (
                // key 不能只用 `m.id`：同名模型可出现在多个 provider 下
                // （`modelKeyOf` 是组合键的唯一实现，见 state-management 模型条目）。
                <option key={modelKeyOf(m)} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        );
      case 'idle':
        return <span className="text-[0.72em] text-text-muted">Loading models…</span>;
    }
  };

  const agentChoices: AgentConfig[] = isNewChat ? chatAgents : cliAgents;
  const agentValue = isNewChat ? value.agentId : value.kind === 'new-cli' ? value.agentId : '';

  // 分组选项算一次：判空与渲染共用，别为同一份列表算两遍。
  const cliOptions = groupOptions(targets, ['cli-terminal'], labelOf);
  const chatOptions = groupOptions(targets, ['chat-tab'], labelOf);

  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-center gap-1.5 text-[0.72em] text-text-muted">
        Target
        <select
          aria-label="Dispatch target"
          className={selectClass}
          value={encodeDispatchTarget(value)}
          onChange={(e) => handleTargetChange(e.target.value)}
        >
          {cliOptions.length > 0 && <optgroup label="Open terminals">{cliOptions}</optgroup>}
          {chatOptions.length > 0 && <optgroup label="Open chats">{chatOptions}</optgroup>}
          <optgroup label="New">
            {groupOptions(targets, ['new-chat', 'new-cli'], labelOf)}
            {/* 候选被调用方裁剪时仍保证当前值可见（不能让 select 显示空） */}
            {!targets.some((t) => t.kind === value.kind) && (
              <option value={encodeDispatchTarget(value)}>{labelOf(value)}</option>
            )}
          </optgroup>
        </select>
      </label>

      {(isNewChat || isNewCli) && (
        <label className="flex items-center gap-1.5 text-[0.72em] text-text-muted">
          Agent
          <select
            aria-label="Agent"
            className={selectClass}
            value={agentValue}
            onChange={(e) => handleAgentChange(e.target.value)}
          >
            <option value="">{isNewChat ? 'Default chat agent' : 'Project default agent'}</option>
            {agentChoices.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {isNewChat && <div className="pl-1">{renderModelControl()}</div>}
    </div>
  );
};

export default React.memo(DispatchTargetPicker);
