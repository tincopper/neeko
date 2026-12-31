/**
 * 序列化 / 反序列化共用的字符串清洗原语。
 */
import { getFileName } from '@/shared/utils/fileTree';

import { MAX_FIELD_LENGTH } from './constants';

export function str(value: unknown, max = MAX_FIELD_LENGTH): string {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) : value;
}

export function fileNameOf(path: string): string {
  const name = getFileName(path);
  return name || path;
}
