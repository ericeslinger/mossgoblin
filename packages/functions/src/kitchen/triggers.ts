import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { NotesTools } from '../mcp/tools';
import { recipeExtractor, recipePages } from './reader';
import { readRecipe } from './recipe-import';
import { ingredientSortWanted, newlyPlanned } from './sort';
import { kitchenSorter } from './sorter';

/**
 * A recipe the app asked to import (#128): read its page and fill it
 * in. Runs as the service account the Claude federation rule trusts,
 * for the pages without recipe data that Claude reads.
 */
export const recipeImport = onDocumentWritten(
  {
    document: 'users/{uid}/notes/{noteId}',
    serviceAccount: 'goblin-titles@',
    memory: '512MiB',
    // A fetch (15 s a hop) and two tries of Claude (90 s each) fit inside.
    timeoutSeconds: 300,
  },
  async (event) => {
    const after = event.data?.after.data();
    if (after?.['kind'] !== 'recipe' || after['importState'] !== 'requested') return;
    const { uid, noteId } = event.params;
    const outcome = await new NotesTools(getFirestore(), uid).finishRecipeImport(noteId, (url) =>
      readRecipe(url, recipePages(), recipeExtractor()),
    );
    logger.info('recipeImport', { noteId, outcome });
  },
);

/**
 * When the write a trigger answers was made, so a write from before
 * Kitchen's move finished asks nothing however late it runs (`sortOff`).
 */
const wroteAt = (time: string): number | undefined => {
  const at = Date.parse(time);
  return Number.isFinite(at) ? at : undefined;
};

/** Two tries of one batch (60 s each) and the reads around them fit inside. */
const SORT_TIMEOUT_SECONDS = 180;
/**
 * A week's run can be three batches (120 lines), so it gets the most
 * an event function may have (review of #409, 2026-12-14); cut short,
 * what was not asked about waits for the next run.
 */
const WEEK_SORT_TIMEOUT_SECONDS = 540;

/**
 * An ingredient made or renamed (2026-12-14; DESIGN.md, Kitchen,
 * Sorting ingredients): when it has no section or a recipe-worded name,
 * and was not asked about for these names, ask; its section filled
 * alone if it had none, the rest stored as a suggestion. A write that
 * leaves the names alone asks nothing (`ingredientSortWanted`), so the
 * run's own write does not set it off again, and a write made before
 * Kitchen's move finished asks nothing either. Quiet on failure: logged,
 * never retried by the platform; the subject is asked about at the
 * next run. As the account the Claude federation rule trusts.
 */
export const ingredientSort = onDocumentWritten(
  {
    document: 'users/{uid}/ingredients/{id}',
    serviceAccount: 'goblin-titles@',
    timeoutSeconds: SORT_TIMEOUT_SECONDS,
  },
  async (event) => {
    if (!ingredientSortWanted(event.data?.before?.data(), event.data?.after?.data())) return;
    const sorter = kitchenSorter();
    if (!sorter) return;
    const { uid, id } = event.params;
    try {
      const counts = await new NotesTools(getFirestore(), uid).sortIngredients(
        [id],
        sorter,
        wroteAt(event.time),
      );
      if (counts.asked || counts.off) logger.info('ingredientSort', { id, ...counts });
    } catch (err) {
      logger.warn('ingredientSort: not sorted; the next run will', { id, err: String(err) });
    }
  },
);

/**
 * A week near now planning a recipe it did not (2026-12-14): the
 * recipe's lines no ingredient surely is are asked about and stored as
 * suggestions; nothing else is written. Its slots' recipe ids are plain,
 * so the decision opens nothing (`newlyPlanned`); the run never writes a
 * week. Quiet on failure, as ingredientSort.
 */
export const weekSort = onDocumentWritten(
  {
    document: 'users/{uid}/kitchenWeeks/{start}',
    serviceAccount: 'goblin-titles@',
    memory: '512MiB',
    timeoutSeconds: WEEK_SORT_TIMEOUT_SECONDS,
  },
  async (event) => {
    const { uid, start } = event.params;
    const recipes = newlyPlanned(
      start,
      event.data?.before?.data(),
      event.data?.after?.data(),
      Date.now(),
    );
    if (!recipes.length) return;
    const sorter = kitchenSorter();
    if (!sorter) return;
    try {
      const counts = await new NotesTools(getFirestore(), uid).sortRecipeLines(
        recipes,
        sorter,
        wroteAt(event.time),
      );
      if (counts.asked || counts.off) logger.info('weekSort', { start, ...counts });
    } catch (err) {
      logger.warn('weekSort: not sorted; the next run will', { start, err: String(err) });
    }
  },
);
