import { Prec } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { keymap, type EditorView, type KeyBinding } from '@codemirror/view';

import {
  isEditorCompositionActive,
  waitForEditorComposition,
} from '@/features/editor/api/editorComposition';

/**
 * 组字期不抢键：等最终提交后再用**最新 selection** 执行；返回 true 表示本次按键已认领。
 * 非组字路径保持同步语义（`run()` 立即执行）。
 */
export function runLspCommandAfterComposition(view: EditorView, run: () => boolean): boolean {
  if (!isEditorCompositionActive(view)) return run();
  void waitForEditorComposition(view).then((result) => {
    if (result !== 'settled') return;
    if (isEditorCompositionActive(view)) return;
    run();
  });
  return true;
}

export interface LspKeymapBindings {
  gotoDefinitionKeys: ReadonlyArray<string | null | undefined>;
  gotoDefinition: (view: EditorView) => boolean;
  findReferencesKeys: ReadonlyArray<string | null | undefined>;
  findReferences: (view: EditorView) => boolean;
  fileStructureKey?: string | null;
  fileStructure: () => boolean;
  /** Go to Symbol（workspace/symbol 搜索 palette）键位；无键位则不注册。 */
  gotoSymbolKey?: string | null;
  gotoSymbol: () => boolean;
  /** 已装配好的附加键位（层级导航等），原样并入。 */
  extraBindings?: readonly KeyBinding[];
}

/**
 * LSP 键位装配：`Prec.high` 压过 `defaultKeymap`（`Ctrl+U` 等冲突），
 * 所有命令统一经组字门控（不按语言/输入法分支）。
 */
export function buildLspKeymap({
  gotoDefinitionKeys,
  gotoDefinition,
  findReferencesKeys,
  findReferences,
  fileStructureKey,
  fileStructure,
  gotoSymbolKey,
  gotoSymbol,
  extraBindings = [],
}: LspKeymapBindings): Extension {
  const bindings: KeyBinding[] = [];
  const addBinding = (key: string | null | undefined, run: (view: EditorView) => boolean) => {
    if (!key) return;
    bindings.push({ key, run: (view) => runLspCommandAfterComposition(view, () => run(view)) });
  };

  for (const key of gotoDefinitionKeys) addBinding(key, gotoDefinition);
  for (const key of findReferencesKeys) addBinding(key, findReferences);
  addBinding(fileStructureKey, fileStructure);
  addBinding(gotoSymbolKey, gotoSymbol);
  bindings.push(...extraBindings);

  return bindings.length > 0 ? Prec.high(keymap.of(bindings)) : [];
}
