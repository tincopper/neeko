import cursorIcon from '../../assets/ides/cursor.png';
import defaultIdeIcon from '../../assets/ides/default.svg';
import golandIcon from '../../assets/ides/goland.svg';
import ideaIcon from '../../assets/ides/idea.svg';
import pycharmIcon from '../../assets/ides/pycharm.svg';
import rustroverIcon from '../../assets/ides/rustrover.svg';
import vscodeIcon from '../../assets/ides/vscode.svg';
import zedIcon from '../../assets/ides/zed.png';

const IDE_ICON_MAP: Record<string, string> = {
  'vscode.svg': vscodeIcon,
  'cursor.png': cursorIcon,
  'zed.png': zedIcon,
  'idea.svg': ideaIcon,
  'goland.svg': golandIcon,
  'rustrover.svg': rustroverIcon,
  'pycharm.svg': pycharmIcon,
  'default.svg': defaultIdeIcon,
};

/** Resolve IDE icon filename to importable URL. Returns default icon if not found. */
export function getIdeIconSrc(icon: string | null | undefined): string {
  if (!icon) return defaultIdeIcon;
  return IDE_ICON_MAP[icon] ?? defaultIdeIcon;
}

export interface IdePreset {
  id: string;
  name: string;
  command: {
    windows: string;
    macos: string;
    linux: string;
  };
  /**
   * macOS LaunchServices fallback 用的 app 显示名（CFBundleName）。
   * 当 PATH shim 不存在导致 `Command::new(<command>)` ENOENT 时，
   * 后端会用 `open -a <macAppName>` 兜底——LaunchServices 按 bundle name 匹配，
   * 不按 CFBundleExecutable，所以 IntelliJ IDEA 这种 command（idea）≠ bundle name
   * 的产品必须显式声明，否则 fallback 也会失败。
   */
  macAppName?: string;
  icon: string;
}

export const IDE_PRESETS: IdePreset[] = [
  {
    id: 'vscode',
    name: 'VS Code',
    command: { windows: 'code', macos: 'code', linux: 'code' },
    macAppName: 'Visual Studio Code',
    icon: 'vscode.svg',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    command: { windows: 'cursor', macos: 'cursor', linux: 'cursor' },
    macAppName: 'Cursor',
    icon: 'cursor.png',
  },
  {
    id: 'zed',
    name: 'Zed',
    command: { windows: 'zed', macos: 'zed', linux: 'zed' },
    macAppName: 'Zed',
    icon: 'zed.png',
  },
  {
    id: 'idea',
    name: 'IntelliJ IDEA',
    command: { windows: 'idea64.exe', macos: 'idea', linux: 'idea.sh' },
    macAppName: 'IntelliJ IDEA',
    icon: 'idea.svg',
  },
  {
    id: 'goland',
    name: 'GoLand',
    command: { windows: 'goland64.exe', macos: 'goland', linux: 'goland.sh' },
    macAppName: 'GoLand',
    icon: 'goland.svg',
  },
  {
    id: 'rustrover',
    name: 'RustRover',
    command: { windows: 'rustrover64.exe', macos: 'rustrover', linux: 'rustrover.sh' },
    macAppName: 'RustRover',
    icon: 'rustrover.svg',
  },
  {
    id: 'pycharm',
    name: 'PyCharm',
    command: { windows: 'pycharm64.exe', macos: 'pycharm', linux: 'pycharm.sh' },
    macAppName: 'PyCharm',
    icon: 'pycharm.svg',
  },
];

// 根据当前平台返回预设命令
export function getIdeCommand(preset: IdePreset): string {
  const platform = navigator.platform.toLowerCase();
  if (platform.includes('win')) return preset.command.windows;
  if (platform.includes('mac')) return preset.command.macos;
  return preset.command.linux;
}

/** Normalize a stored IDE value (path / shim / id) for matching. */
function normalizeIdeToken(value: string): string {
  const trimmed = value.trim().replace(/^["']|["']$/g, '');
  const base = trimmed.split(/[/\\]/).pop() ?? trimmed;
  return base.replace(/\.(exe|cmd|bat|sh)$/i, '').toLowerCase();
}

/**
 * Resolve a stored `selected_ide` value (preset id, platform command, path, or
 * override) to an IDE_PRESETS entry. Returns null for unknown custom tools.
 *
 * Historical data may store either `"vscode"` (preset id) or `"code"` (command);
 * both must resolve to the same preset so icons / launch stay consistent.
 */
export function resolveIdePreset(
  commandOrId: string | null | undefined,
  overrides?: Record<string, string>,
): IdePreset | null {
  if (!commandOrId) return null;
  const raw = commandOrId.trim();
  if (!raw) return null;

  // 1. Exact preset id (`vscode`)
  const byId = IDE_PRESETS.find((p) => p.id === raw);
  if (byId) return byId;

  // 2. Exact platform command (`code`, `idea64.exe`, …)
  for (const preset of IDE_PRESETS) {
    if (
      preset.command.windows === raw ||
      preset.command.macos === raw ||
      preset.command.linux === raw
    ) {
      return preset;
    }
  }

  // 3. User command overrides (presetId → custom command)
  if (overrides) {
    for (const [presetId, cmd] of Object.entries(overrides)) {
      if (cmd === raw) {
        return IDE_PRESETS.find((p) => p.id === presetId) ?? null;
      }
    }
  }

  // 4. Basename / stem fuzzy match (`/usr/local/bin/code` → vscode)
  const token = normalizeIdeToken(raw);
  for (const preset of IDE_PRESETS) {
    if (preset.id.toLowerCase() === token) return preset;
    for (const cmd of [preset.command.windows, preset.command.macos, preset.command.linux]) {
      if (normalizeIdeToken(cmd) === token) return preset;
    }
  }

  return null;
}

/**
 * Resolve stored selected_ide to the actual shell command used to launch.
 * Preset ids (e.g. `vscode`) become platform commands (e.g. `code`).
 */
export function resolveIdeLaunchCommand(
  commandOrId: string | null | undefined,
  overrides?: Record<string, string>,
): string | null {
  if (!commandOrId?.trim()) return null;
  const raw = commandOrId.trim();
  const preset = resolveIdePreset(raw, overrides);
  if (!preset) return raw;
  if (overrides?.[preset.id]) return overrides[preset.id];
  // Keep explicit platform command as-is when it already matches the preset
  if (
    raw === preset.command.windows ||
    raw === preset.command.macos ||
    raw === preset.command.linux
  ) {
    return raw;
  }
  return getIdeCommand(preset);
}

/** Human-readable label for UI (e.g. "VS Code" instead of "vscode" / "code"). */
export function getIdeDisplayName(
  commandOrId: string | null | undefined,
  overrides?: Record<string, string>,
): string {
  if (!commandOrId?.trim()) return 'IDE';
  const preset = resolveIdePreset(commandOrId, overrides);
  return preset?.name ?? commandOrId.trim();
}

/** 根据 IDE 命令 / 预设 id 匹配图标，找不到返回 default */
export function getIdeIconByCommand(
  command: string | null | undefined,
  overrides?: Record<string, string>,
): string {
  const preset = resolveIdePreset(command, overrides);
  if (preset) return IDE_ICON_MAP[preset.icon] ?? defaultIdeIcon;
  return defaultIdeIcon;
}

/**
 * 根据 IDE 命令反查 macOS app 显示名（CFBundleName），
 * 用于后端 LaunchServices fallback。命中不到返回 null。
 */
export function getMacAppNameByCommand(
  command: string | null | undefined,
  overrides?: Record<string, string>,
): string | null {
  const preset = resolveIdePreset(command, overrides);
  return preset?.macAppName ?? null;
}

/**
 * 把下拉框的选中值（`custom:<index>` / 预设 id / 空）解析成 `selected_ide` 要存的命令串。
 *
 * 两个「添加连接项目」对话框（Remote / WSL）此前各自逐字重复这段分支；它属于 IDE 预设
 * 的知识，落在这里才能保证两处的解析规则不会漂移。
 */
export function resolveSelectedIdeCommand(
  selectedIdeId: string | null,
  config: {
    customIdes?: { name: string; command: string }[];
    ideCommandOverrides?: Record<string, string>;
  },
): string | null {
  if (!selectedIdeId) return null;
  if (selectedIdeId.startsWith('custom:')) {
    const customIdx = parseInt(selectedIdeId.replace('custom:', ''), 10);
    return config.customIdes?.[customIdx]?.command ?? null;
  }
  const preset = IDE_PRESETS.find((i) => i.id === selectedIdeId);
  if (!preset) return null;
  return config.ideCommandOverrides?.[preset.id] ?? getIdeCommand(preset);
}
