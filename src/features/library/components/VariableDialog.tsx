import { X } from 'lucide-react';
import React, { useCallback, useMemo, useState } from 'react';

import { useLibraryStore } from '@/features/library/store/libraryStore';
import { cn } from '@/lib/utils';
import { useProjectStore } from '@/shared/store/projectStore';
import type { PromptVariable } from '@/shared/types/library';
import type { Project } from '@/shared/types/project';
import { Button } from '@/ui/Button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/Dialog';

interface VariableDialogProps {
  /** The raw prompt content containing `{{variable}}` placeholders. */
  content: string;
  /** Variable definitions of this prompt; `default` prefills names not covered by project context. */
  variables?: PromptVariable[];
  /** Called with the rendered content when the user confirms. */
  onConfirm: (rendered: string) => void;
  /** Called when the user cancels. */
  onCancel: () => void;
}

/** 稳定空数组：缺省参数不得每次渲染新建 `[]`，否则 `defaults` memo 会失效。 */
const NO_VARIABLES: PromptVariable[] = [];

/**
 * 项目上下文能直接提供的变量 —— **活的实时值**，优先于变量定义里的 `default`。
 *
 * 配置驱动：新增一个上下文变量 = 加一行，渲染与确认逻辑都不用改。
 */
const PROJECT_CONTEXT_VALUES: Record<string, (project: Project) => string | undefined> = {
  projectName: (project) => project.name,
  projectPath: (project) => project.path,
  branch: (project) => project.git_info?.current_branch,
};

/** 取项目上下文里的变量值；无项目或该名字不在表内时返回 `undefined`。 */
function contextValueOf(name: string, project: Project | null): string | undefined {
  return project ? PROJECT_CONTEXT_VALUES[name]?.(project) : undefined;
}

const VariableDialog: React.FC<VariableDialogProps> = React.memo(
  ({ content, variables = NO_VARIABLES, onConfirm, onCancel }) => {
    const detectVariables = useLibraryStore((s) => s.detectVariables);
    const resolveVariables = useLibraryStore((s) => s.resolveVariables);
    const activeProject = useProjectStore((s) => s.activeProject);

    const names = useMemo(() => detectVariables(content), [content, detectVariables]);

    /** 变量定义里的 `default`，按名字索引（项目上下文未提供时用它预填）。 */
    const defaults = useMemo(() => {
      const map: Record<string, string> = {};
      for (const variable of variables) {
        if (variable.default) map[variable.name] = variable.default;
      }
      return map;
    }, [variables]);

    /**
     * 只存**用户改过**的值（含清空）—— 初值在渲染期派生，不用 effect 同步。
     *
     * 此前用 effect 把初值写进 state，而 `activeProject` 会被 git 轮询换成新对象，
     * 弹窗开着时它一变就整表重置，用户已输入的内容被静默清掉。
     */
    const [overrides, setOverrides] = useState<Record<string, string>>({});

    /** 初值优先级：项目上下文活值 > 变量定义 default > 空。 */
    const initialOf = useCallback(
      (name: string): string => contextValueOf(name, activeProject) || defaults[name] || '',
      [activeProject, defaults],
    );

    const valueOf = useCallback(
      (name: string): string => overrides[name] ?? initialOf(name),
      [overrides, initialOf],
    );

    /**
     * 确认时交给 `resolveVariables` 的表：用户改过的名字（含清空）原样带上；
     * 未改过的只带非空初值 —— 空值不入表，`resolveVariables` 才会把 `{{name}}` 原样留下。
     */
    const filled = useMemo(() => {
      const result: Record<string, string> = {};
      for (const name of names) {
        const value = valueOf(name);
        if (name in overrides || value !== '') result[name] = value;
      }
      return result;
    }, [names, overrides, valueOf]);

    const handleChange = useCallback((name: string, value: string) => {
      setOverrides((prev) => ({ ...prev, [name]: value }));
    }, []);

    const handleConfirm = useCallback(() => {
      onConfirm(resolveVariables(content, filled));
    }, [content, filled, resolveVariables, onConfirm]);

    return (
      <Dialog open onOpenChange={(v) => !v && onCancel()}>
        <DialogContent className="max-w-[520px] p-0 gap-0 overflow-hidden">
          <DialogHeader className="px-4 py-3 border-b border-border">
            <DialogTitle className="text-sm font-semibold">Fill Variables</DialogTitle>
            <button
              type="button"
              className="absolute right-3 top-3 p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover"
              onClick={onCancel}
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </DialogHeader>

          <div className="px-4 py-3 space-y-3 max-h-[50vh] overflow-y-auto">
            {names.length === 0 ? (
              <p className="text-[var(--font-size)] text-text-secondary">No variables detected.</p>
            ) : (
              names.map((name) => (
                <div key={name}>
                  <label
                    htmlFor={`var-${name}`}
                    className="block text-[11px] font-medium text-text-muted mb-1"
                  >
                    {name}
                  </label>
                  <input
                    id={`var-${name}`}
                    className={cn(
                      'w-full h-8 px-2.5 text-[var(--font-size)] rounded-md',
                      'bg-bg-primary border border-border text-text-primary',
                      'outline-none focus:border-accent-blue placeholder:text-text-muted',
                    )}
                    placeholder={`Enter ${name}`}
                    value={valueOf(name)}
                    onChange={(e) => handleChange(name, e.target.value)}
                  />
                </div>
              ))
            )}
          </div>

          <div className="px-4 py-3 border-t border-border flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleConfirm()}>
              Insert
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  },
);

VariableDialog.displayName = 'VariableDialog';

export default VariableDialog;
