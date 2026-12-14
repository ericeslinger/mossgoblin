// EMULATOR_ONLY: a refusing recipe site and a scripted recipe reader
// for the emulator, which is off the network and has no Claude, so a
// journey can follow an import a site refused to a pasted page that
// makes the recipe (2026-11-14); and since 2026-12-14 a scripted sorter
// for Kitchen's ingredients, so a journey can see Sort ingredients file
// one. Swapped in for stand-in.ts by the emulator build alone.
import { logger } from 'firebase-functions/v2';
import { type PageFetcher, answeredError, publicFetch } from '../attachments/import';
import type { RecipeExtractor } from './recipe-import';
import type { KitchenSorter } from './sorter';

const onEmulator = (env: NodeJS.ProcessEnv) =>
  env['FUNCTIONS_EMULATOR'] === 'true' && !!env['FIRESTORE_EMULATOR_HOST'];

/**
 * refused.invalid answers 402, as a site that licenses its pages does
 * to a cloud fetch; any other link is fetched as in production, so a
 * .invalid one fails as it always has.
 */
export function standInRecipePages(env: NodeJS.ProcessEnv): PageFetcher | undefined {
  if (!onEmulator(env)) return undefined;
  return async (url) => {
    if (new URL(url).hostname === 'refused.invalid') throw answeredError(402);
    return publicFetch(url);
  };
}

let said = false;

/**
 * Reads a recipe the plain way a journey writes one: its name the first
 * line, then the lines under "Ingredients", then those under "Method",
 * up to "Notes" if there is one. Anything else holds no recipe.
 */
export function standInRecipeReader(env: NodeJS.ProcessEnv): RecipeExtractor | undefined {
  if (!onEmulator(env)) return undefined;
  if (!said) {
    logger.warn('EMULATOR_ONLY: recipes are read by a scripted stand-in, not Claude');
    said = true;
  }
  return async ({ text }) => {
    const lines = text.split('\n').map((l) => l.trim());
    const at = (word: RegExp) => lines.findIndex((l) => word.test(l));
    const ing = at(/^ingredients$/i);
    const met = at(/^(?:method|instructions|directions)$/i);
    if (ing < 1 || met < ing) return undefined;
    const end = at(/^notes$/i);
    return {
      name: lines[0],
      ingredients: lines.slice(ing + 1, met).filter(Boolean),
      method: lines.slice(met + 1, end > met ? end : undefined).filter(Boolean),
    };
  };
}

let saidSort = false;

/** An item's words, in lower case, letters and digits only. */
const wordsIn = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * Sorts the plain way a journey can foresee (2026-12-14): an item goes
 * in the first section one of whose words it has, else it answers
 * OTHER with nothing proposed, so it files nothing it has no word for.
 * (It first guessed the first section, and so filed a journey's flour
 * under Dairy while that journey looked for it under To sort.) It is
 * the same as the first ingredient one of whose names it holds whole
 * and is not itself; no cleaner name is offered. The answer goes
 * through the same strict reading as Claude's.
 */
export function standInKitchenSorter(env: NodeJS.ProcessEnv): KitchenSorter | undefined {
  if (!onEmulator(env)) return undefined;
  if (!saidSort) {
    logger.warn('EMULATOR_ONLY: ingredients are sorted by a scripted stand-in, not Claude');
    saidSort = true;
  }
  return async ({ items, sections, ingredients }) => ({
    answers: items.map(({ id, words }) => {
      const own = wordsIn(words);
      const text = ` ${own.join(' ')} `;
      const section = sections.find((s) => wordsIn(s).some((w) => own.includes(w))) ?? 'OTHER';
      const same = ingredients
        .flatMap((i) => i.names)
        .find((n) => {
          const name = wordsIn(n).join(' ');
          return name && name !== own.join(' ') && text.includes(` ${name} `);
        });
      return { id, name: '', same: same ?? '', section, proposed: '', why: '' };
    }),
  });
}
