/**
 * Editor 设置里的自定义代码模块管理区。
 *
 * 数据只经 `onChange` 回传 `AppConfig.codeSnippets`（保存仍走唯一 config owner）；
 * 编辑器运行时由本地 completion source 按 prefix 展开，支持 `${1}` / `$1` / `${1:name}` / `$0`。
 */
import React, { useMemo, useState } from 'react';

import type { CodeSnippet } from '@/shared/types';
import { LANGUAGE_BY_EXTENSION } from '@/shared/utils/languageRegistry';
import { Button, Input, Switch, Textarea } from '@/ui';

interface CodeModulesSectionProps {
  modules: CodeSnippet[];
  onChange: (next: CodeSnippet[]) => void;
}

const selectClass =
  'bg-bg-tertiary border border-border rounded text-[0.86em] text-text-primary px-2 py-1 outline-none focus:border-accent-blue';

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `snippet-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const CodeModulesSection: React.FC<CodeModulesSectionProps> = ({ modules, onChange }) => {
  const languages = useMemo(
    () => Array.from(new Set(Object.values(LANGUAGE_BY_EXTENSION))).sort(),
    [],
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('');
  const [language, setLanguage] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setPrefix('');
    setLanguage('');
    setDescription('');
    setBody('');
    setError('');
  };

  const startEdit = (module: CodeSnippet) => {
    setEditingId(module.id);
    setName(module.name);
    setPrefix(module.prefix);
    setLanguage(module.languages?.[0] ?? '');
    setDescription(module.description ?? '');
    setBody(module.body);
    setError('');
  };

  const save = () => {
    if (!name.trim() || !prefix.trim() || !body.trim()) {
      setError('Name, prefix and body are required.');
      return;
    }
    const next: CodeSnippet = {
      id: editingId ?? newId(),
      name: name.trim(),
      prefix: prefix.trim(),
      body,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(language ? { languages: [language] } : {}),
      enabled: editingId ? (modules.find((m) => m.id === editingId)?.enabled ?? true) : true,
    };
    onChange(editingId ? modules.map((m) => (m.id === editingId ? next : m)) : [...modules, next]);
    resetForm();
  };

  const toggle = (id: string, enabled: boolean) => {
    onChange(modules.map((m) => (m.id === id ? { ...m, enabled } : m)));
  };

  return (
    <div className="flex flex-col gap-3 py-3 border-b border-border-subtle">
      <div className="text-[0.86em] text-text-primary font-medium">Code Modules</div>
      <div className="text-[0.79em] text-text-muted leading-relaxed">
        Reusable snippets triggered by a completion prefix. Use <code>{'${1}'}</code>,{' '}
        <code>{'$1'}</code>, <code>{'${1:name}'}</code> and <code>$0</code> for tab stops.
      </div>

      {modules.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {modules.map((module) => (
            <div
              key={module.id}
              className="flex items-center gap-2 rounded border border-border-subtle px-2 py-1.5"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.86em] text-text-primary">
                  {module.name}{' '}
                  <code className="text-[0.82em] text-text-muted">{module.prefix}</code>
                </div>
                <div className="truncate text-[0.76em] text-text-muted">
                  {module.languages && module.languages.length > 0
                    ? module.languages.join(', ')
                    : 'All languages'}
                </div>
              </div>
              <Switch
                checked={module.enabled !== false}
                onCheckedChange={(enabled) => toggle(module.id, enabled)}
                aria-label={`Enable ${module.name}`}
              />
              <Button size="sm" variant="ghost" onClick={() => startEdit(module)}>
                Edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onChange(modules.filter((m) => m.id !== module.id))}
              >
                Delete
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-2 rounded border border-border-subtle p-2">
        <div className="text-[0.82em] text-text-secondary">
          {editingId ? 'Edit code module' : 'Add code module'}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Input
            aria-label="Code module name"
            placeholder="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Input
            aria-label="Code module prefix"
            placeholder="Prefix (e.g. log)"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
          />
        </div>
        <select
          aria-label="Code module language"
          className={selectClass}
          value={language}
          onChange={(e) => setLanguage(e.target.value)}
        >
          <option value="">All languages</option>
          {languages.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
        <Input
          aria-label="Code module description"
          placeholder="Description (optional)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <Textarea
          aria-label="Code module body"
          placeholder={'console.log(${1})'}
          rows={4}
          spellCheck={false}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        {error && <div className="text-[0.78em] text-accent-red">{error}</div>}
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={save}>
            {editingId ? 'Save module' : 'Add module'}
          </Button>
          {editingId && (
            <Button size="sm" variant="ghost" onClick={resetForm}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};

export default React.memo(CodeModulesSection);
