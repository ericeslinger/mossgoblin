// Sorting Kitchen's ingredients on the server (Eric, 2026-12-14;
// DESIGN.md, Kitchen, Sorting ingredients). Not an MCP tool: the
// ingredientSort and weekSort triggers and the sortKitchen callable
// (kitchen/triggers.ts, kitchen/callables.ts) hand this a gardener's
// context and a sorter (kitchen/sorter.ts). Every read and write of an
// ingredient or a suggestion goes through the records seam
// (`ctx.records`, `ctx.recordsIn`), which opens and seals their words; a
// recipe is read through the note text boundary (`ctx.readNote`) and
// never written.
//
// What runs: each subject (an ingredient with no section or with a name
// in recipe words, or a line of a planned recipe no ingredient surely
// is) whose suggestion record does not already say its words (`seen`),
// in batches of SORT_BATCH_MAX, at most SORT_RUN_MAX a run. The model's
// reply is read by `readSortReply`; each answer comes to a record and,
// for an ingredient with no section, the section filled alone
// (`sortOutcome`). Each batch is written in one transaction that reads
// again what it writes over: a section is filled only while there is
// none and the names are those asked about, and a record answered
// meanwhile is left alone. Only a batch that filled a section records an
// activity entry, which names no ingredient. A failed batch writes
// nothing, so its subjects are asked about at the next run.
import {
  IngredientDef,
  KITCHEN_SETTINGS_ID,
  KitchenMoveDef,
  KitchenSettingsDef,
  KitchenSuggestionDef,
  type KitchenSuggestionValue,
  KitchenWeekDef,
  PLAN_MOVED,
  type RecordData,
  SORT_BATCH_MAX,
  SORT_RUN_MAX,
  type SortCandidate,
  type SortRequest,
  type SortSubject,
  addDays,
  candidateWords,
  defaultSectionOrder,
  ingredients as recipeLines,
  isIsoDate,
  kitchenConfig as configOf,
  localDate,
  paths,
  readSortReply,
  recipeItemKey,
  recipeWorded,
  resolveItem,
  sortOutcome,
  sortRequest,
  sortSeen,
  suggestionId,
  weekSlots,
} from '@mossgoblin/schema';
import { Timestamp } from 'firebase-admin/firestore';
import { ToolError } from '../tool-error';
import type { RecordBatchWrite } from '../records';
import type { ToolsContext } from './context';
import { type Ingredients, ingredientsOf } from './ingredient';
import { inTrash, webLabel } from './shared';
import { pinsOf } from './shopping';

/** Asks a model about a batch; its reply as parsed, untrusted (kitchen/sorter.ts). */
export type Sorter = (req: SortRequest) => Promise<unknown>;

/** The activity entry's tool, for a batch that filled sections. */
export const SORT_TOOL = 'sort_ingredients';

/** What a run did, in counts only: no name, no line. */
export interface SortCounts {
  /** Why nothing ran, when nothing did. */
  off?: 'kitchen off' | 'not moved' | 'before the move' | 'no key' | 'no sorter';
  /** Subjects asked about. */
  asked: number;
  /** Subjects passed over: their record already says their words. */
  seen: number;
  /** Subjects left for another run, past SORT_RUN_MAX. */
  left: number;
  /** Ingredients given a section alone. */
  filled: number;
  /** Records written open, something offered. */
  offered: number;
  /** Records written with nothing to offer. */
  quiet: number;
  /** Subjects the model gave no trusted answer for. */
  unanswered: number;
  /** Fields or answers the strict reading dropped. */
  dropped: number;
  /** Subjects whose batch failed (the model, or the write). */
  failed: number;
}

export const noSortCounts = (): SortCounts => ({
  asked: 0,
  seen: 0,
  left: 0,
  filled: 0,
  offered: 0,
  quiet: 0,
  unanswered: 0,
  dropped: 0,
  failed: 0,
});

/**
 * Why sorting does not run for this gardener, or nothing when it does:
 * Kitchen switched off, or Kitchen not moved to its records yet (the
 * plan's mark, the move's last part). So the move's own many writes ask
 * nothing; Eric sorts what it made with Sort ingredients after.
 *
 * A trigger also passes `wroteAt`, when the write it answers was made:
 * a write from before the move finished asks nothing either, however
 * late its trigger runs (2026-12-14). Without it, a trigger delayed
 * past the move's end would sort, at a moment nobody can foresee, what
 * the move or Eric wrote before it.
 */
export async function sortOff(ctx: ToolsContext, wroteAt?: number): Promise<SortCounts['off']> {
  try {
    await ctx.requireModule('kitchen', 'sorting ingredients');
  } catch (err) {
    if (err instanceof ToolError) return 'kitchen off';
    throw err;
  }
  const mark = await ctx.records(KitchenMoveDef).get(PLAN_MOVED);
  if (!mark) return 'not moved';
  const at = mark.value?.movedAt;
  if (wroteAt !== undefined && at && wroteAt < at.seconds * 1000 + at.nanoseconds / 1e6) {
    return 'before the move';
  }
  return undefined;
}

/** What the key derives for a run: record ids, digests of words, pin keys. */
export interface Keyed {
  id: (s: SortSubject) => string;
  seen: (words: readonly string[]) => string;
  pinKey: (text: string) => string;
}

/** The key's derivations, or undefined without the key. */
export async function keyedOf(ctx: ToolsContext): Promise<Keyed | undefined> {
  try {
    return await ctx.codec.keyed('kitchenSuggestion', (key) => ({
      id: (s) => suggestionId(key, s),
      seen: (words) => sortSeen(key, words),
      pinKey: (text) => recipeItemKey(key, text),
    }));
  } catch (err) {
    if (err instanceof ToolError) return undefined;
    throw err;
  }
}

/**
 * Eric's sections, as the model is given them: his order, or until he
 * keeps one the order Kitchen draws by (`defaultSectionOrder`), then any
 * other section an ingredient has.
 */
export async function sortSections(ctx: ToolsContext, ings: Ingredients): Promise<string[]> {
  const settings = await ctx.records(KitchenSettingsDef).get(KITCHEN_SETTINGS_ID);
  const order = (settings?.value as { sectionOrder?: string[] } | undefined)?.sectionOrder;
  const config = configOf((await ctx.db.doc(paths.modules(ctx.uid)).get()).get('kitchen.config'));
  return [
    ...(order ?? defaultSectionOrder(config.sections, ings.list)),
    ...ings.list.flatMap((i) => (i.section ? [i.section] : [])),
  ];
}

/**
 * The ingredients worth asking about (`ids`, or every one): with no
 * section, or whose first name is recipe wording ("(about 5 ounces)
 * yellow cornmeal").
 */
export function ingredientCandidates(
  ings: Ingredients,
  keyed: Keyed,
  ids?: readonly string[],
): SortCandidate[] {
  return ings.list
    .filter((i) => (ids ? ids.includes(i.id) : true))
    .filter((i) => !i.section?.trim() || recipeWorded(i.names[0]))
    .map((i) => ({
      about: 'ingredient' as const,
      id: i.id,
      record: keyed.id({ about: 'ingredient', id: i.id }),
      seen: keyed.seen(i.names),
      names: i.names,
      hasSection: !!i.section?.trim(),
    }));
}

/**
 * The lines of `recipeIds` no ingredient surely is: no match, or only a
 * probable one (a pin, a tie the names still say, the first name or
 * another is sure). One per line key, the first recipe seen naming it.
 * A recipe that is not there, in Trash or will not open is passed over.
 */
export async function lineCandidates(
  ctx: ToolsContext,
  ings: Ingredients,
  keyed: Keyed,
  recipeIds: readonly string[],
): Promise<SortCandidate[]> {
  const out = new Map<string, SortCandidate>();
  for (const id of new Set(recipeIds)) {
    const doc = await ctx.readNote(id);
    const known = doc.exists && !doc.locked ? doc.known() : undefined;
    if (!known || known['kind'] !== 'recipe' || inTrash(known)) continue;
    const pins = pinsOf(known['meta']);
    const web = !!webLabel(known).fromWeb;
    for (const line of recipeLines(String(known['body'] ?? ''))) {
      const r = resolveItem(line.text, ings.index, pins, keyed.pinKey(line.text));
      if ((r.ingredient && r.how !== 'probably') || !r.key) continue;
      const record = keyed.id({ about: 'line', key: r.key });
      if (out.has(record)) continue;
      out.set(record, {
        about: 'line',
        record,
        seen: keyed.seen([r.key]),
        text: line.text,
        recipe: id,
        web,
      });
    }
  }
  return [...out.values()];
}

/** The fields a suggestion may hold that a later answer might not give again. */
const OFFER_FIELDS = [
  'ingredient',
  'recipe',
  'item',
  'same',
  'name',
  'section',
  'proposed',
  'why',
  'filled',
  'web',
] as const;

/**
 * Asks about `candidates` and writes what comes of it (the module's
 * header says how). Subjects whose record says their words are passed
 * over; at most SORT_RUN_MAX are asked about.
 */
export async function sortCandidates(
  ctx: ToolsContext,
  sorter: Sorter,
  keyed: Keyed,
  ings: Ingredients,
  candidates: readonly SortCandidate[],
  counts: SortCounts = noSortCounts(),
): Promise<SortCounts> {
  if (!candidates.length) return counts;
  const stored = new Map(
    (await ctx.records(KitchenSuggestionDef).query({})).map((r) => [r.id, r.value]),
  );
  const todo: SortCandidate[] = [];
  const queued = new Set<string>();
  for (const c of candidates) {
    if (queued.has(c.record)) continue;
    queued.add(c.record);
    if (stored.get(c.record)?.seen === c.seen) counts.seen++;
    else todo.push(c);
  }
  // The cap is the run's: a second call in one run has what is left of it.
  const room = Math.max(0, SORT_RUN_MAX - counts.asked);
  counts.left += Math.max(0, todo.length - room);
  const run = todo.slice(0, room);
  if (!run.length) return counts;
  const sections = await sortSections(ctx, ings);
  const known = ings.list.map((i) => ({ id: i.id, names: i.names }));
  for (let at = 0; at < run.length; at += SORT_BATCH_MAX) {
    const batch = run.slice(at, at + SORT_BATCH_MAX);
    counts.asked += batch.length;
    const req = sortRequest(
      batch.map((c, i) => ({ id: String(i + 1), words: candidateWords(c) })),
      sections,
      known,
    );
    let reading: ReturnType<typeof readSortReply>;
    try {
      reading = readSortReply(await sorter(req), req, (id) => {
        const c = batch[Number(id) - 1];
        return c?.about === 'ingredient' ? c.id : undefined;
      });
    } catch {
      // The model failed or timed out: nothing is written, so these are
      // asked about at the next run.
      counts.failed += batch.length;
      continue;
    }
    counts.dropped += reading.dropped.length;
    const answered = new Map(reading.answers.map((a) => [a.id, a]));
    counts.unanswered += batch.filter((_, i) => !answered.has(String(i + 1))).length;
    const pairs = batch.flatMap((c, i) => {
      const a = answered.get(String(i + 1));
      return a ? [{ c, a }] : [];
    });
    try {
      const wrote = await writeBatch(ctx, keyed, pairs);
      counts.filled += wrote.filled;
      counts.offered += wrote.offered;
      counts.quiet += wrote.quiet;
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      counts.failed += pairs.length;
    }
  }
  return counts;
}

/**
 * One batch's records, and the sections filled, in one transaction:
 * each ingredient read again (a section filled only while it has none
 * and its names are those asked about), each record read again (one
 * answered meanwhile left alone), then written.
 */
async function writeBatch(
  ctx: ToolsContext,
  keyed: Keyed,
  pairs: readonly { c: SortCandidate; a: Parameters<typeof sortOutcome>[1] }[],
): Promise<{ filled: number; offered: number; quiet: number }> {
  if (!pairs.length) return { filled: 0, offered: 0, quiet: 0 };
  const summary = 'Filed ingredients under their store sections';
  return ctx.db.runTransaction(async (tx) => {
    const now = Timestamp.fromMillis(ctx.now());
    const stamp = { updatedAt: now, updatedBy: 'claude', agent: ctx.agent };
    const writes: RecordBatchWrite[] = [];
    let filled = 0;
    let offered = 0;
    let quiet = 0;
    for (const { c, a } of pairs) {
      let candidate = c;
      if (c.about === 'ingredient') {
        const ing = (await ctx.records(IngredientDef).get(c.id, tx))?.value;
        if (!ing || keyed.seen(ing.names) !== c.seen) continue;
        candidate = { ...c, hasSection: !!ing.section?.trim() };
      }
      const had = await ctx.records(KitchenSuggestionDef).get(c.record, tx);
      const old = had?.value as KitchenSuggestionValue | undefined;
      if (had && (!old || old.seen === c.seen)) continue;
      const out = sortOutcome(candidate, a);
      const record: RecordData = {
        ...out.record,
        ...stamp,
        ...(had ? {} : { createdAt: now }),
      };
      const stale = OFFER_FIELDS.filter((f) => old && f in old && !(f in record));
      writes.push({
        def: KitchenSuggestionDef,
        id: c.record,
        set: record,
        create: true,
        ...(stale.length ? { remove: stale } : {}),
      });
      if (out.record['state'] === 'open') offered++;
      else quiet++;
      if (out.fill && c.about === 'ingredient') {
        writes.push({ def: IngredientDef, id: c.id, set: { section: out.fill, ...stamp } });
        filled++;
      }
    }
    if (!writes.length) return { filled, offered, quiet };
    const write = await ctx.recordsIn(tx, writes, summary);
    write.commit();
    // A section filled is a change to Eric's data, said in the change
    // log as an assistant's is; a suggestion alone is not a change.
    if (filled) {
      tx.set(...ctx.activity(SORT_TOOL, summary, []));
    }
    return { filled, offered, quiet };
  });
}

/**
 * Sorts `ids` (the ingredientSort trigger, with `wroteAt` the time of
 * the write it answers): each worth asking about, not yet asked.
 */
export async function sortIngredientsNow(
  ctx: ToolsContext,
  sorter: Sorter,
  ids: readonly string[],
  wroteAt?: number,
): Promise<SortCounts> {
  const off = await sortOff(ctx, wroteAt);
  if (off) return { ...noSortCounts(), off };
  const keyed = await keyedOf(ctx);
  if (!keyed) return { ...noSortCounts(), off: 'no key' };
  const ings = await ingredientsOf(ctx);
  return sortCandidates(ctx, sorter, keyed, ings, ingredientCandidates(ings, keyed, ids));
}

/**
 * Sorts the lines of `recipeIds` no ingredient surely is (the weekSort
 * trigger, with `wroteAt` the time of the week's write).
 */
export async function sortRecipeLines(
  ctx: ToolsContext,
  sorter: Sorter,
  recipeIds: readonly string[],
  wroteAt?: number,
): Promise<SortCounts> {
  const off = await sortOff(ctx, wroteAt);
  if (off) return { ...noSortCounts(), off };
  const keyed = await keyedOf(ctx);
  if (!keyed) return { ...noSortCounts(), off: 'no key' };
  const ings = await ingredientsOf(ctx);
  const lines = await lineCandidates(ctx, ings, keyed, recipeIds);
  return sortCandidates(ctx, sorter, keyed, ings, lines);
}

/**
 * The recipes planned and not yet made in the weeks from this one to
 * the next: each week whose first day is within six days before today
 * or seven after (UTC calendar days, so a week of slack either way).
 */
export async function plannedRecipes(ctx: ToolsContext): Promise<string[]> {
  const today = localDate(ctx.now());
  const from = addDays(today, -6);
  const to = addDays(today, 7);
  const weeks = await ctx.records(KitchenWeekDef).query({});
  const ids = new Set<string>();
  for (const w of weeks) {
    const v = w.value as { start?: string; slots?: Record<string, unknown> } | undefined;
    if (!v?.start || !isIsoDate(v.start) || v.start < from || v.start > to) continue;
    for (const s of weekSlots(v.start, v.slots, [])) {
      if (!s.made) for (const d of s.dishes) ids.add(d.recipe);
    }
  }
  return [...ids];
}

/**
 * Sorts what is there (the sortKitchen callable, Eric's Sort
 * ingredients): every ingredient worth asking about, then every line of
 * this and next week's planned recipes no ingredient surely is, each
 * not asked about yet for its words. Ingredients first, so a section
 * filled is there before the lines are asked about.
 */
export async function sortKitchenNow(ctx: ToolsContext, sorter: Sorter): Promise<SortCounts> {
  const off = await sortOff(ctx);
  if (off) return { ...noSortCounts(), off };
  const keyed = await keyedOf(ctx);
  if (!keyed) return { ...noSortCounts(), off: 'no key' };
  const ings = await ingredientsOf(ctx);
  const counts = await sortCandidates(ctx, sorter, keyed, ings, ingredientCandidates(ings, keyed));
  const after = await ingredientsOf(ctx);
  const lines = await lineCandidates(ctx, after, keyed, await plannedRecipes(ctx));
  return sortCandidates(ctx, sorter, keyed, after, lines, counts);
}
