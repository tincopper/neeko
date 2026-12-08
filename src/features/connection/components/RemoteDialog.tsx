import { useState, useEffect, useRef } from 'react';

import { AgentIcon } from '@/features/agent';
import { useAppContext } from '@/shared/contexts/AppContext';
import { useProjectStore } from '@/shared/store/projectStore';
import type { AuthMethod, ConnectionProjectInput } from '@/shared/types';
import {
  connectionRemembersCredentials,
  remoteConnectionKey,
  remoteEnvironmentForConnection,
} from '@/shared/utils/connectionIdentity';
import {
  getIdeCommand,
  getIdeIconSrc,
  IDE_PRESETS,
  resolveSelectedIdeCommand,
} from '@/shared/utils/idePresets';
import { randomAvatarColor } from '@/shared/utils/projectAvatar';
import { Button } from '@/ui/Button';
import { Checkbox } from '@/ui/Checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/ui/Dialog';
import { Input } from '@/ui/Input';
import { Radio } from '@/ui/Radio';

import serverIcon from '../../../assets/server.svg';
import { testRemoteConnection, listRemoteDirectories } from '../api/connectionApi';

import { PathSuggestionList } from './PathSuggestionList';
import { SelectMenu, type SelectMenuOption } from './SelectMenu';

interface RemoteDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * 提交「哪个环境 + 哪个路径」；存在性由后端 `add_connection_project` 建立。
   *
   * 失败时**必须**抛出：对话框据此保留输入并显示错误，不写任何 UI 状态（禁止半态）。
   */
  onAdd: (input: ConnectionProjectInput) => void | Promise<unknown>;
  addProjectMode?: boolean;
  /** 分组键 = 连接身份（`host:port:username`）；向已有服务器添加项目时传入。 */
  selectedConnectionKey?: string;
}
export function RemoteDialog({
  isOpen,
  onClose,
  onAdd,
  addProjectMode = false,
  selectedConnectionKey,
}: RemoteDialogProps) {
  const { agents, config } = useAppContext();
  const [step, setStep] = useState<'server-config' | 'add-project'>(
    addProjectMode ? 'add-project' : 'server-config',
  );
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [username, setUsername] = useState('');
  const [authType, setAuthType] = useState<'password' | 'key'>('password');
  const [password, setPassword] = useState('');
  const [keyPath, setKeyPath] = useState('');
  const [saveCredentials, setSaveCredentials] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectPath, setProjectPath] = useState('');
  // 已有服务器的建连信息（从 `projectStore.projects` 派生 —— 环境是唯一真相）
  const projects = useProjectStore((state) => state.projects);
  const [selectedServer, setSelectedServer] = useState<{
    host: string;
    port: number;
    username: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [agentDropdownOpen, setAgentDropdownOpen] = useState(false);
  const agentDropdownRef = useRef<HTMLDivElement>(null);
  const [selectedIdeId, setSelectedIdeId] = useState<string | null>(null);
  const [ideDropdownOpen, setIdeDropdownOpen] = useState(false);
  const ideDropdownRef = useRef<HTMLDivElement>(null);

  // 路径自动补全状态
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  // 非阻断的存在性提示（不阻止提交，只把「服务器上没看到这个目录」说出来）
  const [pathHint, setPathHint] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const pathDebounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchSeq = useRef(0);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const pathWrapperRef = useRef<HTMLDivElement>(null);

  // 点击补全框外侧关闭
  useEffect(() => {
    if (!showSuggestions) return;
    const handleClick = (e: MouseEvent) => {
      if (pathWrapperRef.current && !pathWrapperRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [showSuggestions]);

  // Sync selected server when the connection key prop changes
  useEffect(() => {
    if (!isOpen || !addProjectMode || !selectedConnectionKey) return;
    // 连接身份 → 建连信息。凭据也在环境里：重启后这里仍能取到（B2 的修法）。
    const env = remoteEnvironmentForConnection(projects, selectedConnectionKey);
    if (!env) return;
    // Defer to avoid sync setState in effect
    Promise.resolve().then(() => {
      setSelectedServer({ host: env.host, port: env.port, username: env.username });
      setStep('add-project');
    });
  }, [isOpen, addProjectMode, selectedConnectionKey, projects]);

  /**
   * 当前 add-project 步骤可用的 auth。
   *
   * `selectedServer` 分支必须从 `projectStore.projects` 取（`environment.auth`）：
   * 曾经只查 `existingEntryAuth`（= 内存 `remoteAuthStore`），而它唯一的填充点是
   * 同一次会话里的 `handleEntryAdd` —— 重启后为空，于是点分组头的「+」永远报
   * `Credentials are required`（B2）。
   */
  const getCurrentAuth = (): AuthMethod | null => {
    if (selectedServer) {
      const key = remoteConnectionKey(selectedServer);
      const env = remoteEnvironmentForConnection(useProjectStore.getState().projects, key);
      if (!env || env.auth === 'Unset') return null;
      return env.auth;
    }
    if (authType === 'password' && password) return { Password: password };
    if (authType === 'key' && keyPath) return { KeyFile: keyPath };
    return null;
  };

  const getCurrentHost = () => selectedServer?.host ?? host;
  const getCurrentPort = () => (selectedServer ? selectedServer.port : parseInt(port) || 22);
  const getCurrentUsername = () => selectedServer?.username ?? username;

  const fetchSuggestions = async (inputPath: string) => {
    const seq = ++fetchSeq.current;
    const auth = getCurrentAuth();
    if (!auth || !getCurrentHost()) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    if (!inputPath) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }

    const lastSlash = inputPath.lastIndexOf('/');
    const parentDir = lastSlash === -1 ? '/' : inputPath.slice(0, lastSlash) || '/';
    const prefix = lastSlash === -1 ? inputPath : inputPath.slice(lastSlash + 1);

    setLoadingSuggestions(true);
    try {
      const dirs = await listRemoteDirectories(
        getCurrentHost(),
        getCurrentPort(),
        getCurrentUsername(),
        auth,
        parentDir,
      );
      if (seq !== fetchSeq.current) return;
      const base = parentDir === '/' ? '' : parentDir;
      const filtered = dirs
        .filter((d) => d.toLowerCase().startsWith(prefix.toLowerCase()))
        .map((d) => `${base}/${d}`);
      setSuggestions(filtered);
      setShowSuggestions(filtered.length > 0);
      setActiveSuggestion(-1);

      // 存在性**提示**（不阻断）：列目录成功且既无同名条目、也无前缀匹配时才提示 ——
      // 正在输入一个真实目录名的前几个字符时不得报「不存在」。
      const exact = dirs.some((d) => d === prefix);
      setPathHint(
        prefix && !exact && filtered.length === 0
          ? `“${prefix}” was not found under ${parentDir}. You can still add it.`
          : null,
      );
    } catch {
      if (seq !== fetchSeq.current) return;
      setSuggestions([]);
      setShowSuggestions(false);
      // 列目录失败只代表「没法验证」，不得声称路径不存在
      setPathHint(null);
    } finally {
      if (seq === fetchSeq.current) setLoadingSuggestions(false);
    }
  };

  const handlePathChange = (newPath: string) => {
    setProjectPath(newPath);
    if (newPath) {
      const name = newPath.replace(/\/$/, '').split('/').filter(Boolean).pop() || '';
      setProjectName(name);
    }
    setActiveSuggestion(-1);
    if (pathDebounceTimer.current) clearTimeout(pathDebounceTimer.current);
    pathDebounceTimer.current = setTimeout(() => fetchSuggestions(newPath), 400);
  };

  const handleSelectSuggestion = (suggestion: string) => {
    setProjectPath(suggestion);
    const name = suggestion.replace(/\/$/, '').split('/').filter(Boolean).pop() || '';
    setProjectName(name);
    setShowSuggestions(false);
    setActiveSuggestion(-1);
    pathInputRef.current?.focus();
    if (pathDebounceTimer.current) clearTimeout(pathDebounceTimer.current);
    pathDebounceTimer.current = setTimeout(() => fetchSuggestions(suggestion + '/'), 0);
  };

  const handlePathKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showSuggestions || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSuggestion((prev) => Math.min(prev + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSuggestion((prev) => Math.max(prev - 1, -1));
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      if (activeSuggestion >= 0) {
        e.preventDefault();
        handleSelectSuggestion(suggestions[activeSuggestion]);
      } else if (e.key === 'Tab' && suggestions.length > 0) {
        e.preventDefault();
        handleSelectSuggestion(suggestions[0]);
      }
    } else if (e.key === 'Escape') {
      setShowSuggestions(false);
    }
  };

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? null;
  const agentOptions: SelectMenuOption[] = [
    {
      id: null,
      label: 'None',
      icon: <AgentIcon icon={null} fallback="&#9889;" />,
    },
    ...agents
      .filter((a) => a.enabled)
      .map((agent) => ({
        id: agent.id,
        label: agent.name,
        secondary: agent.command,
        icon: <AgentIcon icon={agent.icon} />,
      })),
  ];
  const selectAgent = (id: string | null) => {
    setSelectedAgentId(id);
    setAgentDropdownOpen(false);
  };

  const selectedIdePreset =
    selectedIdeId && !selectedIdeId.startsWith('custom:')
      ? (IDE_PRESETS.find((i) => i.id === selectedIdeId) ?? null)
      : null;
  const selectedIdeCustomName = selectedIdeId?.startsWith('custom:')
    ? (config.customIdes?.[parseInt(selectedIdeId.replace('custom:', ''), 10)]?.name ??
      'Custom IDE')
    : null;
  const ideOptions: SelectMenuOption[] = [
    { id: null, label: 'None' },
    ...IDE_PRESETS.filter((preset) => ['vscode', 'cursor', 'zed'].includes(preset.id)).map(
      (preset) => ({
        id: preset.id,
        label: preset.name,
        secondary: config.ideCommandOverrides?.[preset.id] ?? getIdeCommand(preset),
        icon: <img src={getIdeIconSrc(preset.icon)} alt="" className="w-4 h-4" />,
      }),
    ),
  ];
  const selectIde = (id: string | null) => {
    setSelectedIdeId(id);
    setIdeDropdownOpen(false);
  };

  const handleConnect = async () => {
    if (!host || !username) {
      setError('Please fill in host and username');
      return;
    }
    const auth: AuthMethod =
      authType === 'password' ? { Password: password } : { KeyFile: keyPath };

    setError(null);
    setConnecting(true);
    try {
      await testRemoteConnection(host, parseInt(port) || 22, username, auth);
      setStep('add-project');
      // 连接成功后聚焦路径输入并触发初始补全
      setTimeout(() => {
        pathInputRef.current?.focus();
        fetchSuggestions('/');
      }, 50);
    } catch (err) {
      setError(`Connection failed: ${err}`);
    } finally {
      setConnecting(false);
    }
  };

  const handleAddProject = async () => {
    if (!projectName || !projectPath) {
      setError('Please fill in all fields');
      return;
    }

    // 凭据是建连的一部分（环境自足）：缺凭据就没有可用的 Remote 环境
    const auth = getCurrentAuth();
    if (!auth) {
      setError('Credentials are required to add a project on this server');
      return;
    }

    const selectedIdeCommand = resolveSelectedIdeCommand(selectedIdeId, config);

    const environment: ConnectionProjectInput['environment'] = {
      type: 'Remote',
      host: getCurrentHost(),
      port: getCurrentPort(),
      username: getCurrentUsername(),
      auth,
    };

    const input: ConnectionProjectInput = {
      environment,
      name: projectName,
      path: projectPath,
      agentId: selectedAgentId,
      ide: selectedIdeCommand,
      avatarColor: randomAvatarColor(),
      // 凭据本身在 `environment.auth`；这里只声明「落盘时是否记住」。
      // 已有服务器沿用它的策略：否则 `unwrap_or(false)` 会把新项目静默降级成 Unset。
      rememberCredentials: selectedServer
        ? connectionRemembersCredentials(
            useProjectStore.getState().projects,
            remoteConnectionKey(selectedServer),
          )
        : saveCredentials,
    };

    setError(null);
    setAdding(true);
    try {
      // 存在性 + 落盘都在这条链上；失败则不写任何 UI 状态，对话框保留输入
      await onAdd(input);
      resetState();
      onClose();
    } catch (err) {
      setError(`Failed to add project: ${err}`);
    } finally {
      setAdding(false);
    }
  };

  const resetState = () => {
    setStep('server-config');
    setHost('');
    setPort('22');
    setUsername('');
    setAuthType('password');
    setPassword('');
    setKeyPath('');
    setSaveCredentials(false);
    setProjectName('');
    setProjectPath('');
    setSelectedServer(null);
    setError(null);
    setConnecting(false);
    setAdding(false);
    setSelectedAgentId(null);
    setAgentDropdownOpen(false);
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveSuggestion(-1);
    setPathHint(null);
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const previewName =
    projectPath.replace(/\/$/, '').split('/').filter(Boolean).pop() || projectPath;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent className="min-w-[460px] max-w-[560px]">
        <DialogHeader>
          <DialogTitle>
            {step === 'server-config' ? 'Add Remote Server' : 'Add Remote Project'}
          </DialogTitle>
        </DialogHeader>

        {error && (
          <p className="text-accent-red bg-accent-red/10 border border-accent-red rounded-md p-3 mb-4 text-[13px]">
            {error}
          </p>
        )}

        {step === 'server-config' ? (
          <>
            <label
              htmlFor="remote-host"
              className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide"
            >
              Host
            </label>
            <Input
              id="remote-host"
              type="text"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="192.168.1.100 or example.com"
            />

            <label
              htmlFor="remote-port"
              className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide mt-3"
            >
              Port
            </label>
            <Input
              id="remote-port"
              type="number"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              placeholder="22"
            />

            <label
              htmlFor="remote-username"
              className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide mt-3"
            >
              Username
            </label>
            <Input
              id="remote-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="root"
            />

            <span className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide mt-3">
              Auth Type
            </span>
            <div className="flex gap-5 mb-4">
              <Radio checked={authType === 'password'} onChange={() => setAuthType('password')}>
                Password
              </Radio>
              <Radio checked={authType === 'key'} onChange={() => setAuthType('key')}>
                Key File
              </Radio>
            </div>

            {authType === 'password' ? (
              <>
                <label
                  htmlFor="remote-password"
                  className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide mt-3"
                >
                  Password
                </label>
                <Input
                  id="remote-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </>
            ) : (
              <>
                <label
                  htmlFor="remote-key-path"
                  className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide mt-3"
                >
                  Key File Path
                </label>
                <Input
                  id="remote-key-path"
                  type="text"
                  value={keyPath}
                  onChange={(e) => setKeyPath(e.target.value)}
                  placeholder="~/.ssh/id_rsa"
                />
              </>
            )}

            <Checkbox
              className="mt-3.5"
              checked={saveCredentials}
              onCheckedChange={(c) => setSaveCredentials(!!c)}
              label="Save credentials (stored locally with Base64 obfuscation)"
            />
          </>
        ) : (
          <>
            {/* 服务器信息 */}
            <span className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide">
              Server
            </span>
            <div className="flex items-center gap-2.5 px-3 py-2.5 bg-bg-tertiary border border-border rounded-md mb-4">
              <img
                className="text-[16px] text-text-secondary"
                src={serverIcon}
                width={15}
                height={15}
                alt=""
              />
              <span>{selectedServer ? selectedServer.host : `${host}:${port}`}</span>
            </div>

            {/* 路径输入 + 自动补全 */}
            <span className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide mt-3">
              Project Path (on server)
            </span>
            <div className="relative w-full" ref={pathWrapperRef}>
              <input
                ref={pathInputRef}
                type="text"
                value={projectPath}
                onChange={(e) => handlePathChange(e.target.value)}
                onKeyDown={handlePathKeyDown}
                onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
                placeholder="/home/user/my-project"
                className="w-full p-3 bg-bg-primary border border-border rounded-md text-text-primary text-[var(--font-size)] font-mono outline-none transition-border-color duration-200 focus:border-accent-blue"
                autoComplete="off"
                spellCheck={false}
              />
              {showSuggestions && (
                <PathSuggestionList
                  suggestions={suggestions}
                  loading={loadingSuggestions}
                  activeSuggestion={activeSuggestion}
                  onSelect={handleSelectSuggestion}
                />
              )}
            </div>

            {/* 非阻断存在性提示：列目录没看到这个目录时说出来，但不拦提交 */}
            {pathHint && <p className="mt-1.5 text-[12px] text-text-muted">{pathHint}</p>}

            {/* 项目名预览 */}
            {projectPath && projectPath !== '/' && (
              <div className="flex items-center gap-2.5 px-3 py-2.5 bg-accent-blue/8 border border-accent-blue/30 rounded-md mt-3">
                <span className="text-xs text-text-secondary shrink-0">Project name:</span>
                <span className="font-mono text-[13px] text-accent-blue font-medium whitespace-nowrap overflow-hidden text-ellipsis">
                  {previewName}
                </span>
              </div>
            )}

            {/* Agent 选择 */}
            <span className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide mt-3.5">
              Agent
            </span>
            <div className="relative w-full mt-1" ref={agentDropdownRef}>
              <button
                className="flex items-center gap-2 p-1.5 px-3 bg-bg-tertiary border border-border rounded-md cursor-pointer text-text-primary text-sm transition-all duration-200 hover:bg-bg-hover hover:border-accent-blue w-full"
                onClick={() => setAgentDropdownOpen((v) => !v)}
              >
                {selectedAgent ? (
                  <>
                    <AgentIcon icon={selectedAgent.icon} />
                    <span className="font-medium">{selectedAgent.name}</span>
                  </>
                ) : (
                  <>
                    <AgentIcon icon={null} fallback="&#9889;" />
                    <span className="font-medium">None</span>
                  </>
                )}
                <span className="text-xs text-text-secondary ml-auto">
                  {agentDropdownOpen ? '\u2212' : '+'}
                </span>
              </button>
              {agentDropdownOpen && (
                <SelectMenu
                  options={agentOptions}
                  selectedId={selectedAgentId}
                  onSelect={selectAgent}
                />
              )}
            </div>

            {/* IDE 选择 */}
            <span className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide mt-3.5">
              IDE
            </span>
            <div className="relative w-full mt-1" ref={ideDropdownRef}>
              <button
                className="flex items-center gap-2 p-1.5 px-3 bg-bg-tertiary border border-border rounded-md cursor-pointer text-text-primary text-sm transition-all duration-200 hover:bg-bg-hover hover:border-accent-blue w-full"
                onClick={() => setIdeDropdownOpen((v) => !v)}
              >
                {selectedIdePreset ? (
                  <>
                    <img src={getIdeIconSrc(selectedIdePreset.icon)} alt="" className="w-4 h-4" />
                    <span className="font-medium">{selectedIdePreset.name}</span>
                  </>
                ) : selectedIdeCustomName ? (
                  <>
                    <img src={getIdeIconSrc(null)} alt="" className="w-4 h-4" />
                    <span className="font-medium">{selectedIdeCustomName}</span>
                  </>
                ) : (
                  <span className="font-medium opacity-50">None (VSCode/Cursor/Zed)</span>
                )}
                <span className="text-xs text-text-secondary ml-auto">
                  {ideDropdownOpen ? '\u2212' : '+'}
                </span>
              </button>
              {ideDropdownOpen && (
                <SelectMenu options={ideOptions} selectedId={selectedIdeId} onSelect={selectIde} />
              )}
            </div>
          </>
        )}

        <DialogFooter>
          <Button variant="secondary" onClick={handleClose}>
            Cancel
          </Button>
          {step === 'server-config' ? (
            <Button
              variant="primary"
              onClick={handleConnect}
              disabled={!host || !username || connecting}
            >
              {connecting ? 'Connecting...' : 'Connect'}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={handleAddProject}
              disabled={!projectName || !projectPath || adding}
            >
              {adding ? 'Adding...' : 'Add'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
