// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { createBooleanPreference } from '../booleanPreference';
import type { PreferenceStorage } from '../preferenceStorage';

const KEY = 'neeko.test.flag';

function memoryStorage(initial: Record<string, string> = {}): PreferenceStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

const throwingStorage: PreferenceStorage = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
};

describe('createBooleanPreference — 解析', () => {
  it('只有精确的 true 才算开启', () => {
    const preference = createBooleanPreference(KEY);

    expect(preference.read(memoryStorage({ [KEY]: 'true' }))).toBe(true);
  });

  it('其余一律关闭：缺省、false、以及看起来像真的垃圾值', () => {
    const preference = createBooleanPreference(KEY);

    for (const raw of ['false', '', '1', 'yes', 'TRUE', '{"value":true}']) {
      expect(preference.read(memoryStorage({ [KEY]: raw }))).toBe(false);
    }
    expect(preference.read(memoryStorage())).toBe(false);
  });
});

describe('createBooleanPreference — 容错', () => {
  it('storage 不可用时读回 false', () => {
    expect(createBooleanPreference(KEY).read(null)).toBe(false);
  });

  it('读抛错时读回 false，不把异常抛给调用方', () => {
    expect(createBooleanPreference(KEY).read(throwingStorage)).toBe(false);
  });

  it('写抛错时静默（一次偏好没存上不该让开关报错）', () => {
    expect(() => createBooleanPreference(KEY).write(true, throwingStorage)).not.toThrow();
  });

  it('storage 不可用时写静默跳过', () => {
    expect(() => createBooleanPreference(KEY).write(true, null)).not.toThrow();
  });
});

describe('createBooleanPreference — 写入', () => {
  it('true / false 用同一个 key', () => {
    const preference = createBooleanPreference(KEY);
    const storage = memoryStorage();

    preference.write(true, storage);
    expect(storage.data[KEY]).toBe('true');

    preference.write(false, storage);
    expect(storage.data[KEY]).toBe('false');
  });

  it('两个实例互不干扰（key 是唯一的差异）', () => {
    const a = createBooleanPreference('neeko.test.a');
    const b = createBooleanPreference('neeko.test.b');
    const storage = memoryStorage();

    a.write(true, storage);

    expect(a.read(storage)).toBe(true);
    expect(b.read(storage)).toBe(false);
  });
});
