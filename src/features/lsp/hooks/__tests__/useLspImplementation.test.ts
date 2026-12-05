import { rust } from '@codemirror/lang-rust';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetHierarchyCachesForTests } from '../../hierarchy/hierarchyCache';
import { useLspImplementation } from '../useLspImplementation';

const api = vi.hoisted(() => ({
  lspGoToImplementation: vi.fn(),
  lspGoToDefinition: vi.fn(),
  lspRequest: vi.fn(),
}));

const strategy = vi.hoisted(() => ({
  current: 'none' as 'none' | 'implementation' | 'implHeader',
}));

vi.mock('@/features/lsp/api/lspApi', () => ({
  lspGoToImplementation: api.lspGoToImplementation,
  lspGoToDefinition: api.lspGoToDefinition,
  lspRequest: api.lspRequest,
}));

vi.mock('@/features/lsp/api/languageMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/lsp/api/languageMap')>();
  return {
    ...actual,
    lspImplementationReverse: () => strategy.current,
  };
});

function response(uri: string, line = 10, character = 0, fileContent: string | null = null) {
  return {
    lspResult: {
      uri,
      range: { start: { line, character }, end: { line, character: character + 4 } },
    },
    fileContent,
  };
}

const views: EditorView[] = [];

function makeView(doc: string, anchor: number): EditorView {
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [rust()] }),
    parent: document.body,
  });
  view.dispatch({ selection: { anchor } });
  views.push(view);
  return view;
}

function renderImplementation(
  view: EditorView | null = null,
  previewOf?: (u: string, l: number) => string | null,
) {
  return renderHook(() =>
    useLspImplementation({
      projectPath: '/repo',
      lspLanguageIdRef: { current: 'go' },
      editorViewRef: { current: view },
      previewOf,
    }),
  );
}

describe('useLspImplementation — 正向（接口 → 实现）', () => {
  beforeEach(() => {
    __resetHierarchyCachesForTests();
    api.lspGoToImplementation.mockReset();
    api.lspGoToDefinition.mockReset();
    api.lspRequest.mockReset();
  });

  afterEach(() => {
    for (const view of views.splice(0)) view.destroy();
  });

  it('结果去重 + 过滤自身 + role=interface + 预读内容透传', async () => {
    api.lspGoToImplementation.mockResolvedValue({
      lspResult: [
        response('file:///impl.rs', 8, 2).lspResult, // 首条：后端预读的就是它
        response('file:///a.go', 4, 7).lspResult, // 自身 → 丢弃
        response('file:///impl.rs', 8, 2).lspResult, // 重复 → 去重
        response('file:///other.rs', 1, 0).lspResult,
      ],
      fileContent: 'impl body',
    });

    const { result } = renderImplementation(null, () => 'preview line');
    const res = await act(() => result.current.findImplementations('file:///a.go', 4, 7));

    expect(api.lspGoToImplementation).toHaveBeenCalledWith('/repo', 'go', 'file:///a.go', 4, 7);
    expect(res.role).toBe('interface');
    expect(res.targets.map((t) => `${t.uri}:${t.line}:${t.character}`)).toEqual([
      'file:///impl.rs:8:2',
      'file:///other.rs:1:0',
    ]);
    expect(res.targets[0].preview).toBe('preview line');
    expect(res.preloadedContent).toBe('impl body');
  });

  it('无 projectPath → 空结果且不请求', async () => {
    const { result } = renderHook(() =>
      useLspImplementation({
        projectPath: null,
        lspLanguageIdRef: { current: 'go' },
        editorViewRef: { current: null },
      }),
    );
    const res = await act(() => result.current.findImplementations('file:///a.go', 0, 0));
    expect(res.targets).toEqual([]);
    expect(api.lspGoToImplementation).not.toHaveBeenCalled();
  });

  it('同位置连按两次只请求一次（缓存）', async () => {
    api.lspGoToImplementation.mockResolvedValue(response('file:///impl.rs'));
    const { result } = renderImplementation();

    await act(() => result.current.findImplementations('file:///a.go', 1, 2));
    await act(() => result.current.findImplementations('file:///a.go', 1, 2));

    expect(api.lspGoToImplementation).toHaveBeenCalledTimes(1);
  });
});

describe('useLspImplementation — 反向策略分派（插件数据，红线 15）', () => {
  beforeEach(() => {
    __resetHierarchyCachesForTests();
    api.lspGoToImplementation.mockReset();
    api.lspGoToDefinition.mockReset();
    api.lspRequest.mockReset();
  });

  afterEach(() => {
    for (const view of views.splice(0)) view.destroy();
  });

  it('策略 none → 空结果且一次请求都不发（不显示入口而不是点了没反应）', async () => {
    strategy.current = 'none';
    const { result } = renderImplementation();

    const res = await act(() => result.current.findSuper('file:///a.lua', 1, 2));

    expect(res).toEqual({ role: 'implementation', targets: [], truncated: false });
    expect(api.lspGoToImplementation).not.toHaveBeenCalled();
    expect(api.lspGoToDefinition).not.toHaveBeenCalled();
  });

  it('策略 implementation（Go）→ 反向 implementation，且过滤自身（RA 陷阱同族）', async () => {
    strategy.current = 'implementation';
    api.lspGoToImplementation.mockResolvedValue({
      lspResult: [
        response('file:///iface.go', 2, 1).lspResult,
        response('file:///a.go', 6, 3).lspResult, // 自身
      ],
      fileContent: null,
    });
    const { result } = renderImplementation();

    const res = await act(() => result.current.findSuper('file:///a.go', 6, 3));

    expect(api.lspGoToImplementation).toHaveBeenCalledWith('/repo', 'go', 'file:///a.go', 6, 3);
    expect(res.role).toBe('implementation');
    expect(res.targets.map((t) => t.uri)).toEqual(['file:///iface.go']);
  });

  it('策略 implHeader（Rust）→ 在 impl 头部 trait 名上发 definition', async () => {
    strategy.current = 'implHeader';
    const src = ['impl Greeter for English {', '    fn greet(&self) {}', '}'].join('\n');
    const view = makeView(src, src.indexOf('fn greet') + 4);
    api.lspGoToDefinition.mockResolvedValue(response('file:///trait.rs', 0, 5, 'trait Greeter {}'));

    const { result } = renderImplementation(view);
    const res = await act(() => result.current.findSuper('file:///a.rs', 1, 4));

    // trait 名 `Greeter` 在 0-based 行 0、列 5
    expect(api.lspGoToDefinition).toHaveBeenCalledWith('/repo', 'go', 'file:///a.rs', 0, 5);
    expect(res.role).toBe('implementation');
    expect(res.targets.map((t) => t.uri)).toEqual(['file:///trait.rs']);
    expect(res.preloadedContent).toBe('trait Greeter {}');
  });

  it('策略 implHeader 但光标在 inherent impl 内 → 空结果，不发 definition', async () => {
    strategy.current = 'implHeader';
    const src = ['impl English {', '    fn new() -> Self { English {} }', '}'].join('\n');
    const view = makeView(src, src.indexOf('fn new'));

    const { result } = renderImplementation(view);
    const res = await act(() => result.current.findSuper('file:///a.rs', 1, 4));

    expect(res.targets).toEqual([]);
    expect(api.lspGoToDefinition).not.toHaveBeenCalled();
  });

  it('策略 implHeader 但没有编辑器视图 → 空结果（不猜位置）', async () => {
    strategy.current = 'implHeader';
    const { result } = renderImplementation(null);

    const res = await act(() => result.current.findSuper('file:///a.rs', 1, 4));

    expect(res.targets).toEqual([]);
    expect(api.lspGoToDefinition).not.toHaveBeenCalled();
  });
});

describe('useLspImplementation — findBackground（无副作用的后台通道）', () => {
  beforeEach(() => {
    __resetHierarchyCachesForTests();
    api.lspGoToImplementation.mockReset();
    api.lspGoToDefinition.mockReset();
    api.lspRequest.mockReset();
    strategy.current = 'none';
  });

  afterEach(() => {
    for (const view of views.splice(0)) view.destroy();
  });

  it('正向走通用 lspRequest（不记账、不预读），结果仍是语义结果', async () => {
    api.lspRequest.mockResolvedValue([
      response('file:///impl.go', 8, 2).lspResult,
      response('file:///a.go', 4, 7).lspResult, // 自身 → 过滤
    ]);
    const { result } = renderImplementation(null, () => 'preview');

    const res = await act(() => result.current.findBackground('forward', 'file:///a.go', 4, 7));

    expect(api.lspRequest).toHaveBeenCalledWith('/repo', 'go', 'textDocument/implementation', {
      textDocument: { uri: 'file:///a.go' },
      position: { line: 4, character: 7 },
    });
    // 副作用通道一次都不碰（不记账 preauth、不预读首目标内容 = 不读盘）。
    expect(api.lspGoToImplementation).not.toHaveBeenCalled();
    expect(api.lspGoToDefinition).not.toHaveBeenCalled();
    expect(res.role).toBe('interface');
    expect(res.targets.map((t) => t.uri)).toEqual(['file:///impl.go']);
    expect(res.targets[0].preview).toBe('preview');
  });

  it('反向策略 none → 零请求（lens 在无反向入口的语言上不得发请求）', async () => {
    strategy.current = 'none';
    const { result } = renderImplementation();

    const res = await act(() => result.current.findBackground('reverse', 'file:///a.lua', 1, 2));

    expect(res).toEqual({ role: 'implementation', targets: [], truncated: false });
    expect(api.lspRequest).not.toHaveBeenCalled();
  });

  it('反向策略 implementation → 同一 method，位置即用户光标', async () => {
    strategy.current = 'implementation';
    api.lspRequest.mockResolvedValue(response('file:///iface.go', 2, 1).lspResult);
    const { result } = renderImplementation();

    await act(() => result.current.findBackground('reverse', 'file:///a.go', 6, 3));

    expect(api.lspRequest).toHaveBeenCalledWith('/repo', 'go', 'textDocument/implementation', {
      textDocument: { uri: 'file:///a.go' },
      position: { line: 6, character: 3 },
    });
  });

  it('反向策略 implHeader → definition 打在 impl 头部的 trait 名位置（不是用户光标）', async () => {
    strategy.current = 'implHeader';
    const src = ['impl Greeter for English {', '    fn greet(&self) {}', '}'].join('\n');
    const view = makeView(src, src.indexOf('fn greet') + 4);
    api.lspRequest.mockResolvedValue(response('file:///trait.rs', 0, 5).lspResult);

    const { result } = renderImplementation(view);
    await act(() => result.current.findBackground('reverse', 'file:///a.rs', 1, 4));

    expect(api.lspRequest).toHaveBeenCalledWith('/repo', 'go', 'textDocument/definition', {
      textDocument: { uri: 'file:///a.rs' },
      position: { line: 0, character: 5 },
    });
    expect(api.lspGoToDefinition).not.toHaveBeenCalled();
  });

  it('不使用 3s TTL 缓存（后台查询按文档代在调度器内缓存，这里每次都要真的问）', async () => {
    strategy.current = 'implementation';
    api.lspRequest.mockResolvedValue(response('file:///impl.go').lspResult);
    const { result } = renderImplementation();

    await act(() => result.current.findBackground('forward', 'file:///a.go', 1, 2));
    await act(() => result.current.findBackground('forward', 'file:///a.go', 1, 2));

    expect(api.lspRequest).toHaveBeenCalledTimes(2);
  });

  it('请求失败 → 空结果（后台查询的失败在 UI 上等价于「无关系」）', async () => {
    api.lspRequest.mockRejectedValue(new Error('session gone'));
    const { result } = renderImplementation();

    const res = await act(() => result.current.findBackground('forward', 'file:///a.go', 1, 2));

    expect(res).toEqual({ role: 'interface', targets: [], truncated: false });
  });
});
