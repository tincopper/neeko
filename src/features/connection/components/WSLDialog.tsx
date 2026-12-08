import { useState, useEffect, useRef, useCallback } from 'react';

import { AgentIcon } from '@/features/agent';
import { useAppContext } from '@/shared/contexts/AppContext';
import { useProjectStore } from '@/shared/store/projectStore';
import type { ConnectionProjectInput } from '@/shared/types';
import { getDistroIcon } from '@/shared/utils/distros';
import {
  IDE_PRESETS,
  getIdeCommand,
  getIdeIconSrc,
  resolveSelectedIdeCommand,
} from '@/shared/utils/idePresets';
import { randomAvatarColor } from '@/shared/utils/projectAvatar';
import { Button } from '@/ui/Button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/ui/Dialog';
import { Input } from '@/ui/Input';

import { getWslDistros, getWslDirectories, getWslHomeDir } from '../api/connectionApi';

import { PathSuggestionList } from './PathSuggestionList';
import { SelectMenu, type SelectMenuOption } from './SelectMenu';

interface WSLDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * 提交「哪个发行版 + 哪个路径」；存在性由后端 `add_connection_project` 建立。
   *
   * 失败时**必须**抛出：对话框据此保留输入并显示错误，不写任何 UI 状态（禁止半态）。
   */
  onAdd: (input: ConnectionProjectInput) => void | Promise<unknown>;
  /** 传入时直接跳到 select-path 步骤并预选该发行版（分组键 = distro）。 */
  selectedConnectionKey?: string;
}
export function WSLDialog({ isOpen, onClose, onAdd, selectedConnectionKey }: WSLDialogProps) {
  const { agents, config } = useAppContext();
  const [step, setStep] = useState<'select-distro' | 'select-path'>('select-distro');
  const [distros, setDistros] = useState<string[]>([]);
  const [selectedDistro, setSelectedDistro] = useState<string>('');
  const [inputPath, setInputPath] = useState<string>('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [loadingDistros, setLoadingDistros] = useState(false);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [agentDropdownOpen, setAgentDropdownOpen] = useState(false);
  const [selectedIdeId, setSelectedIdeId] = useState<string | null>(null);
  const [ideDropdownOpen, setIdeDropdownOpen] = useState(false);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchSeq = useRef(0); // 用于丢弃过期请求结果
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null); // 用于点击外侧关闭
  const agentDropdownRef = useRef<HTMLDivElement>(null);
  const ideDropdownRef = useRef<HTMLDivElement>(null);
  const handleSelectDistroRef = useRef<(distro: string) => Promise<void>>(async () => {});

  // 点击补全框外侧关闭下拉
  useEffect(() => {
    if (!showSuggestions) return;
    const handleClick = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [showSuggestions]);

  const loadDistros = async () => {
    try {
      setLoadingDistros(true);
      setError(null);
      const result = await getWslDistros();
      setDistros(result);
    } catch (err) {
      setError(`Failed to load WSL distros: ${err}`);
    } finally {
      setLoadingDistros(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    if (selectedConnectionKey) {
      // 分组键就是发行版（连接身份）—— 不需要任何条目实体
      handleSelectDistroRef.current(selectedConnectionKey);
      return;
    }
    // Defer to avoid sync setState in effect (loadDistros calls setState internally)
    Promise.resolve().then(() => loadDistros());
  }, [isOpen, selectedConnectionKey]);

  // 根据输入路径查询补全。使用序号丢弃过期结果，避免慢请求覆盖新结果。
  const fetchSuggestions = useCallback(async (path: string, distro: string) => {
    const seq = ++fetchSeq.current;

    if (!path) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }

    const lastSlash = path.lastIndexOf('/');
    const parentDir = lastSlash === -1 ? '/' : path.slice(0, lastSlash) || '/';
    const prefix = lastSlash === -1 ? path : path.slice(lastSlash + 1);

    setLoadingSuggestions(true);
    try {
      const dirs = await getWslDirectories(distro, parentDir);
      if (seq !== fetchSeq.current) return; // 过期，丢弃
      const base = parentDir === '/' ? '' : parentDir;
      const filtered = dirs
        .filter((d) => d.toLowerCase().startsWith(prefix.toLowerCase()))
        .map((d) => `${base}/${d}`);
      setSuggestions(filtered);
      setShowSuggestions(filtered.length > 0);
      setActiveSuggestion(-1);
    } catch {
      if (seq !== fetchSeq.current) return;
      setSuggestions([]);
      setShowSuggestions(false);
    } finally {
      if (seq === fetchSeq.current) setLoadingSuggestions(false);
    }
  }, []);

  const handleSelectDistro = useCallback(
    async (distro: string) => {
      setSelectedDistro(distro);
      let homeDir = '/home';
      try {
        homeDir = await getWslHomeDir(distro);
      } catch {
        /* ignore */
      }
      setInputPath(homeDir);
      setStep('select-path');
      setTimeout(() => {
        inputRef.current?.focus();
        fetchSuggestions(homeDir, distro);
      }, 50);
    },
    [fetchSuggestions],
  );

  useEffect(() => {
    handleSelectDistroRef.current = handleSelectDistro;
  }, [handleSelectDistro]);

  const handlePathChange = (newPath: string) => {
    setInputPath(newPath);
    setActiveSuggestion(-1);
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    // 400ms debounce：减少在用户连续输入时的请求频率
    debounceTimer.current = setTimeout(() => fetchSuggestions(newPath, selectedDistro), 400);
  };

  // 选择一条建议：填入路径并立即展示该目录下的子目录
  const handleSelectSuggestion = (suggestion: string) => {
    setInputPath(suggestion);
    setShowSuggestions(false);
    setActiveSuggestion(-1);
    inputRef.current?.focus();
    // 展示所选目录的子目录列表
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => fetchSuggestions(suggestion + '/', selectedDistro), 0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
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

  const handleConfirmPath = async () => {
    const finalPath = inputPath.endsWith('/') ? inputPath.slice(0, -1) : inputPath;

    if (!finalPath || finalPath === '/') {
      setError('Please enter a valid path');
      return;
    }

    const projectName = finalPath.split('/').filter(Boolean).pop() || finalPath;

    // 解析 selected_ide 命令
    const selectedIdeCommand = resolveSelectedIdeCommand(selectedIdeId, config);

    // 「重复路径」判据只看 `projectStore.projects`（唯一真相）：条目镜像已删除。
    const duplicate = useProjectStore
      .getState()
      .projects.some(
        (p) =>
          p.environment.type === 'Wsl' &&
          p.environment.distro === selectedDistro &&
          p.path === finalPath,
      );
    if (duplicate) {
      setError('This path is already added');
      return;
    }

    const input: ConnectionProjectInput = {
      environment: { type: 'Wsl', distro: selectedDistro },
      name: projectName,
      path: finalPath,
      agentId: selectedAgentId,
      ide: selectedIdeCommand,
      avatarColor: randomAvatarColor(),
    };

    setError(null);
    setAdding(true);
    try {
      // 与 SSH 同一条创建链：后端建立存在性 → projectStore 投影 → 落盘
      await onAdd(input);
      handleClose();
    } catch (err) {
      setError(`Failed to add project: ${err}`);
    } finally {
      setAdding(false);
    }
  };

  const handleClose = () => {
    setStep('select-distro');
    setSelectedDistro('');
    setInputPath('');
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveSuggestion(-1);
    setError(null);
    setSelectedAgentId(null);
    setAgentDropdownOpen(false);
    onClose();
  };

  const previewName = inputPath.replace(/\/$/, '').split('/').filter(Boolean).pop() || inputPath;
  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? null;
  const agentOptions: SelectMenuOption[] = [
    { id: null, label: 'None', icon: <AgentIcon icon={null} fallback="&#9889;" /> },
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
    ? (config.customIdes?.[Number(selectedIdeId.replace('custom:', ''))]?.name ?? 'Custom IDE')
    : null;
  const ideOptions: SelectMenuOption[] = [
    { id: null, label: 'None' },
    ...IDE_PRESETS.filter((preset) => ['vscode', 'cursor', 'zed'].includes(preset.id)).map(
      (preset) => ({
        id: preset.id,
        label: preset.name,
        secondary: config.ideCommandOverrides?.[preset.id] ?? getIdeCommand(preset),
        icon: <img src={getIdeIconSrc(preset.icon)} alt="" style={{ width: 16, height: 16 }} />,
      }),
    ),
  ];
  const selectIde = (id: string | null) => {
    setSelectedIdeId(id);
    setIdeDropdownOpen(false);
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>
            {step === 'select-distro' ? 'Select WSL Distro' : 'Add WSL Project'}
          </DialogTitle>
        </DialogHeader>

        {error && (
          <p className="text-accent-red bg-accent-red/10 border border-accent-red rounded-md p-3 mb-4 text-[13px]">
            {error}
          </p>
        )}

        {step === 'select-distro' ? (
          <>
            {loadingDistros ? (
              <p className="text-text-secondary text-center py-5">Loading WSL distros...</p>
            ) : distros.length === 0 ? (
              <p className="text-text-secondary text-center py-5">
                No WSL distros found. Please install a WSL distro first.
              </p>
            ) : (
              <div className="flex flex-col gap-1 mb-4 max-h-[300px] overflow-y-auto">
                {distros.map((distro) => (
                  <div
                    key={distro}
                    role="button"
                    tabIndex={0}
                    className="flex items-center gap-2.5 py-3 px-3.5 rounded-md cursor-pointer border border-border bg-bg-tertiary transition-all duration-150 hover:bg-bg-hover hover:border-accent-blue"
                    onClick={() => handleSelectDistro(distro)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectDistro(distro);
                      }
                    }}
                  >
                    <img
                      className="text-[18px] text-text-secondary"
                      src={getDistroIcon(distro)}
                      width={15}
                      height={15}
                      alt=""
                    />
                    <span className="text-sm text-text-primary">{distro}</span>
                    <span className="ml-auto text-text-muted text-lg">›</span>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex items-center gap-2.5 px-3 py-2.5 bg-bg-tertiary rounded-md mb-4">
              <img
                className="text-[18px] text-text-secondary"
                src={getDistroIcon(selectedDistro)}
                width={15}
                height={15}
                alt=""
              />
              <span className="text-sm font-medium text-text-primary">{selectedDistro}</span>
            </div>

            <label
              htmlFor="wsl-project-path"
              className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide"
            >
              Project Path
            </label>
            <div className="relative w-full" ref={wrapperRef}>
              <Input
                ref={inputRef}
                value={inputPath}
                onChange={(e) => handlePathChange(e.target.value)}
                onKeyDown={handleKeyDown}
                onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
                placeholder="/home/user/my-project"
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

            {inputPath && inputPath !== '/' && (
              <div className="flex items-center gap-2.5 px-3 py-2.5 bg-accent-blue/8 border border-accent-blue/30 rounded-md mt-3">
                <span className="text-xs text-text-secondary shrink-0">Project name:</span>
                <span className="font-mono text-[13px] text-accent-blue font-medium whitespace-nowrap overflow-hidden text-ellipsis">
                  {previewName}
                </span>
              </div>
            )}

            {/* Agent 选择 */}
            <span
              className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide"
              style={{ marginTop: 14 }}
            >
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
            <span
              className="block text-xs font-medium text-text-secondary mb-1.5 uppercase tracking-wide"
              style={{ marginTop: 14 }}
            >
              IDE
            </span>
            <div className="relative w-full mt-1" ref={ideDropdownRef}>
              <button
                className="flex items-center gap-2 p-1.5 px-3 bg-bg-tertiary border border-border rounded-md cursor-pointer text-text-primary text-sm transition-all duration-200 hover:bg-bg-hover hover:border-accent-blue w-full"
                onClick={() => setIdeDropdownOpen((v) => !v)}
              >
                {selectedIdePreset ? (
                  <>
                    <img
                      src={getIdeIconSrc(selectedIdePreset.icon)}
                      alt=""
                      style={{ width: 16, height: 16 }}
                    />
                    <span className="font-medium">{selectedIdePreset.name}</span>
                  </>
                ) : selectedIdeCustomName ? (
                  <>
                    <img src={getIdeIconSrc(null)} alt="" style={{ width: 16, height: 16 }} />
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
          {step === 'select-path' && (
            <Button
              variant="primary"
              onClick={handleConfirmPath}
              disabled={!inputPath || inputPath === '/' || adding}
            >
              {adding ? 'Adding...' : 'Add'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
