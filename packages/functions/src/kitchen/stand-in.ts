// The production stand-ins for the recipe importer's page fetcher and
// model, and since 2026-12-14 for the ingredient sorter's model: there
// are none. The emulator build (scripts/build-functions.mjs,
// MOSSGOBLIN_EMULATOR_BUILD) puts stand-in.emulator.ts in this module's
// place; the deploy dry run proves that one never reaches a production
// bundle.
import type { PageFetcher } from '../attachments/import';
import type { RecipeExtractor } from './recipe-import';
import type { KitchenSorter } from './sorter';

/** Never a stand-in here: production fetches the real page. */
export function standInRecipePages(_env: NodeJS.ProcessEnv): PageFetcher | undefined {
  return undefined;
}

/** Never a stand-in here either: production reads a page with Claude, or not at all. */
export function standInRecipeReader(_env: NodeJS.ProcessEnv): RecipeExtractor | undefined {
  return undefined;
}

/** None for sorting either: production asks Claude, or does not sort (2026-12-14). */
export function standInKitchenSorter(_env: NodeJS.ProcessEnv): KitchenSorter | undefined {
  return undefined;
}
