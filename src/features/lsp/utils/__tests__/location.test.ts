// @vitest-environment node
/**
 * 共用 Location/LocationLink 解析器的判据用例。
 *
 * 重点是**两种形态的取舍一致**：跳转与层级关系读同一份解析结果，不允许各自对
 * `targetSelectionRange` 与 `targetRange` 做不同选择（那会让同一符号在两个入口
 * 落到不同列）。
 */
import { describe, expect, it } from 'vitest';

import { firstLspLocation, toLspLocation, toLspLocations } from '../location';

const selection = {
  start: { line: 3, character: 4 },
  end: { line: 3, character: 9 },
};
const fullRange = {
  start: { line: 2, character: 0 },
  end: { line: 6, character: 1 },
};

const location = { uri: 'file:///repo/a.go', range: selection };
const locationLink = {
  targetUri: 'file:///repo/b.go',
  targetRange: fullRange,
  targetSelectionRange: selection,
};

describe('toLspLocation', () => {
  it('解析 Location 形态', () => {
    expect(toLspLocation(location)).toEqual({ uri: 'file:///repo/a.go', range: selection });
  });

  it('解析 LocationLink 形态并优先取 targetSelectionRange（落点对准标识符）', () => {
    expect(toLspLocation(locationLink)).toEqual({ uri: 'file:///repo/b.go', range: selection });
  });

  it('LocationLink 缺 targetSelectionRange 时回落到 targetRange', () => {
    // 显式构造「只有 targetRange」的形态（解构弃元会触发 no-unused-vars）。
    const withoutSelection = { targetUri: locationLink.targetUri, targetRange: fullRange };
    expect(toLspLocation(withoutSelection)).toEqual({
      uri: 'file:///repo/b.go',
      range: fullRange,
    });
  });

  it('缺 uri / 缺 range / 非对象一律 null', () => {
    expect(toLspLocation({ range: selection })).toBeNull();
    expect(toLspLocation({ uri: 'file:///repo/a.go' })).toBeNull();
    expect(toLspLocation({ targetUri: 'file:///repo/b.go' })).toBeNull();
    expect(toLspLocation(null)).toBeNull();
    expect(toLspLocation(undefined)).toBeNull();
    expect(toLspLocation('file:///repo/a.go')).toBeNull();
    expect(toLspLocation(42)).toBeNull();
  });
});

describe('toLspLocations', () => {
  it('数组保序解析并跳过畸形项', () => {
    const mixed = [location, { nope: true }, locationLink, null];
    expect(toLspLocations(mixed)).toEqual([
      { uri: 'file:///repo/a.go', range: selection },
      { uri: 'file:///repo/b.go', range: selection },
    ]);
  });

  it('单对象与空结果', () => {
    expect(toLspLocations(location)).toHaveLength(1);
    expect(toLspLocations(locationLink)).toHaveLength(1);
    expect(toLspLocations(null)).toEqual([]);
    expect(toLspLocations([])).toEqual([]);
  });
});

describe('firstLspLocation', () => {
  it('取第一个可解析项（数组 / 单值）', () => {
    expect(firstLspLocation([{ nope: true }, locationLink])).toEqual({
      uri: 'file:///repo/b.go',
      range: selection,
    });
    expect(firstLspLocation(location)).toEqual({ uri: 'file:///repo/a.go', range: selection });
  });

  it('无可解析项返回 null（不抛错）', () => {
    expect(firstLspLocation([])).toBeNull();
    expect(firstLspLocation(null)).toBeNull();
    expect(firstLspLocation([{ nope: true }])).toBeNull();
  });
});
