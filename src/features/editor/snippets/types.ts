import type { Completion } from '@codemirror/autocomplete';
import type { EditorState } from '@codemirror/state';

export interface SnippetProviderInput {
  state: EditorState;
  fileName: string;
  languageId: string | null;
  word: string;
  explicit: boolean;
}

export type BuiltinSnippetProvider = (input: SnippetProviderInput) => Completion[];
