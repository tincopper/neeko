/**
 * LSP 键位装配：组字期不抢键，settle 后再用最新 selection 执行；
 * 非组字路径保持同步语义。
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { editorCompositionGate } from '@/features/editor/api/editorComposition';

import { buildLspKeymap, runLspCommandAfterComposition } from '../lspKeymapAssembly';

const views: EditorView[] = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.useRealTimers();
});

function realView(): EditorView {
  const view = new EditorView({
    state: EditorState.create({ doc: '', extensions: [editorCompositionGate] }),
  });
  document.body.appendChild(view.dom);
  views.push(view);
  return view;
}

function composition(type: 'compositionstart' | 'compositionend'): CompositionEvent {
  return new CompositionEvent(type, { bubbles: true, data: '' });
}

describe('runLspCommandAfterComposition', () => {
  it('非组字：立即执行并透传结果', () => {
    const run = vi.fn(() => true);

    expect(runLspCommandAfterComposition(realView(), run)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('组字中：认领按键但不执行，settle 后执行一次', async () => {
    const view = realView();
    view.contentDOM.dispatchEvent(composition('compositionstart'));
    const run = vi.fn(() => true);

    expect(runLspCommandAfterComposition(view, run)).toBe(true);
    expect(run).not.toHaveBeenCalled();

    view.contentDOM.dispatchEvent(composition('compositionend'));
    await Promise.resolve();
    vi.advanceTimersByTime(32);
    await Promise.resolve();

    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('buildLspKeymap', () => {
  it('无任何键位时返回空扩展（不注册空 keymap）', () => {
    expect(
      buildLspKeymap({
        gotoDefinitionKeys: [],
        gotoDefinition: () => true,
        findReferencesKeys: [],
        findReferences: () => true,
        fileStructure: () => true,
        gotoSymbol: () => true,
      }),
    ).toEqual([]);
  });

  it('gotoSymbol 键位触发 handler（Go to Symbol 入口）', () => {
    const run = vi.fn(() => true);
    const view = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: [
          editorCompositionGate,
          buildLspKeymap({
            gotoDefinitionKeys: [],
            gotoDefinition: () => true,
            findReferencesKeys: [],
            findReferences: () => true,
            fileStructure: () => true,
            gotoSymbolKey: 'Mod-t',
            gotoSymbol: run,
          }),
        ],
      }),
    });
    document.body.appendChild(view.dom);
    views.push(view);

    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 't', ctrlKey: true, bubbles: true }),
    );

    expect(run).toHaveBeenCalledTimes(1);
  });
});
