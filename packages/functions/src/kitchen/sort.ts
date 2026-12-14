// When Kitchen's sorting triggers ask (2026-12-14; DESIGN.md, Kitchen,
// Sorting ingredients): pure decisions over the plain fields of a write,
// before anything is opened or read, so most writes cost nothing. The
// run itself (mcp/tools/kitchen-sort.ts) decides the rest once the words
// are open: an ingredient is asked about only with no section or a
// recipe-worded first name, and never again for the same names.
import { addDays, localDate } from '@mossgoblin/schema';

type Data = Record<string, unknown>;

/**
 * Whether an ingredient's write could want sorting: it was made, or its
 * names changed (compared as stored, sealed, never opened). A write
 * that leaves the names as they were, as the server's own section fill
 * does, asks nothing, so the run's write cannot set it off again; nor
 * does a section Eric cleared, which leaves the names as they were.
 */
export function ingredientSortWanted(before: Data | undefined, after: Data | undefined): boolean {
  if (!after || !Array.isArray(after['names'])) return false;
  if (!before) return true;
  return JSON.stringify(before['names']) !== JSON.stringify(after['names']);
}

/** The recipe ids a week's stored slots plan, those of slots marked made apart when asked. */
function plannedIn(week: Data | undefined, notMade: boolean): Set<string> {
  const out = new Set<string>();
  const slots = week?.['slots'];
  if (!slots || typeof slots !== 'object') return out;
  for (const slot of Object.values(slots as Record<string, unknown>)) {
    if (!slot || typeof slot !== 'object') continue;
    const s = slot as { made?: unknown; dishes?: unknown };
    if (notMade && s.made === true) continue;
    if (!Array.isArray(s.dishes)) continue;
    for (const d of s.dishes) {
      const recipe = (d as { recipe?: unknown } | null)?.recipe;
      if (typeof recipe === 'string' && recipe) out.add(recipe);
    }
  }
  return out;
}

/**
 * The recipes a week's write newly plans, not made (the plain recipe
 * ids of its slots, never its words): those its slots hold after the
 * write and held nowhere before it. Only for a week near now, its
 * first day from seven days before today to fourteen after, so the
 * move's writing of past weeks, or a tick on the list, asks nothing.
 */
export function newlyPlanned(
  start: string,
  before: Data | undefined,
  after: Data | undefined,
  now: number,
): string[] {
  const today = localDate(now);
  if (!after || start < addDays(today, -7) || start > addDays(today, 14)) return [];
  const had = plannedIn(before, false);
  return [...plannedIn(after, true)].filter((id) => !had.has(id));
}
