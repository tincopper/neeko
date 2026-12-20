import type { DebugRunRecipe } from './contracts';

/**
 * Recipe replayers are registered by the owning language chain.
 *
 * The dispatcher must stay free of static imports into `languages/` or the debug
 * store: those modules transitively import this file through the session slice,
 * so a static edge would form a dependency cycle.
 */
type NativeRecipe = Extract<DebugRunRecipe, { kind: 'native' }>;
type JavaRecipe = Extract<DebugRunRecipe, { kind: 'java' }>;
type ConfigRecipe = Extract<DebugRunRecipe, { kind: 'config' }>;

export type RecipeReplayer<R extends DebugRunRecipe> = (recipe: R) => Promise<void>;

const nativeReplayers = new Map<
  NativeRecipe['request']['target']['language'],
  RecipeReplayer<NativeRecipe>
>();
let javaReplayer: RecipeReplayer<JavaRecipe> | null = null;
let configReplayer: RecipeReplayer<ConfigRecipe> | null = null;

export function registerNativeRecipeReplayer(
  language: NativeRecipe['request']['target']['language'],
  replayer: RecipeReplayer<NativeRecipe>,
): void {
  nativeReplayers.set(language, replayer);
}

export function registerJavaRecipeReplayer(replayer: RecipeReplayer<JavaRecipe>): void {
  javaReplayer = replayer;
}

export function registerConfigRecipeReplayer(replayer: RecipeReplayer<ConfigRecipe>): void {
  configReplayer = replayer;
}

/** Replay one data recipe through its owning language chain (artifacts rebuilt). */
export async function replayDebugRecipe(recipe: DebugRunRecipe): Promise<void> {
  switch (recipe.kind) {
    case 'native':
      await nativeReplayers.get(recipe.request.target.language)?.(recipe);
      return;
    case 'java':
      await javaReplayer?.(recipe);
      return;
    case 'config':
      await configReplayer?.(recipe);
      return;
  }
}
