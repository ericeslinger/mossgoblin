// Sorting Kitchen's ingredients (Eric, 2026-12-06 question, 2026-12-14
// go-ahead; DESIGN.md, Kitchen, Sorting ingredients). A small model
// judges, deterministic code does the list arithmetic, as before: the
// model is asked, for each item (an unresolved recipe line's words, or
// an ingredient's names), which of Eric's own sections it goes in, or
// OTHER with a proposed new one and a line why; whether it is the same
// as one of his ingredients; and a cleaner name. Everything here is
// pure and shared by the server and, at stage 2, the app:
//
// - the request the model is given (`sortRequest`), capped;
// - the strict reading of its answer (`readSortReply`): a fixed choice
//   that is not one of those given (a section, an ingredient) drops the
//   item's whole answer; free text that breaks its rule (a name with a
//   word the item does not have, a proposal or reason that is not short
//   plain words) drops that field alone;
// - the suggestion record (`KitchenSuggestion`, in the registry), its
//   derived id and the keyed digest of the words it was made from, so a
//   subject is asked about once for those words.
//
// Alone, the server may only fill a section on an ingredient that has
// none; a match, a name and a new section are suggestions Eric takes or
// dismisses (stage 2).
import { z } from 'zod';
import { normalizeName } from './concepts';
import {
  INGREDIENT_ID,
  INGREDIENT_NAMES_MAX,
  INGREDIENT_NAME_MAX,
  INGREDIENT_TEXT_STORED_MAX,
  type NamesIndex,
  cleanNames,
  resolveItem,
  unlinkedName,
} from './ingredients';
import { matchKey } from './match';
import { TO_SORT } from './kitchen-week';
import { AgentName, Author, Timestamp } from './model';
import { unitOf } from './recipes';
import { sealedText } from './records/def';
import { type DataKey, keyedDigest, toBase64Url } from './sealed';

/** Items asked about in one call of the model. */
export const SORT_BATCH_MAX = 40;
/** Items one run asks about at most; the rest wait for the next run. */
export const SORT_RUN_MAX = 120;
/** Sections the model is given at most (as many as Eric's order may hold, and some). */
export const SORT_SECTIONS_MAX = 80;
/** Ingredients the model is given at most, every name of each. */
export const SORT_INGREDIENTS_MAX = 600;
/** The longest item's words the model is given, in characters. */
export const SORT_WORDS_MAX = 200;
/** The longest new section the model may propose, in characters, and in words. */
export const SORT_PROPOSED_MAX = 40;
export const SORT_PROPOSED_WORDS_MAX = 4;
/** The longest reason, in characters; a longer one is cut at a word. */
export const SORT_WHY_MAX = 160;
/** The most words a cleaned name may have. */
export const SORT_NAME_WORDS_MAX = 8;
/** What the model answers for an item that fits none of the sections. */
export const SORT_OTHER = 'OTHER';
/** The assistant the server's sorting writes as, in the change log. */
export const SORT_AGENT = 'Mossgoblin';

/** One item the model is asked about: a short id (1, 2, ...), and its words. */
export interface SortItem {
  id: string;
  words: string;
}

/** An ingredient as the model is shown it: its id (never shown) and names. */
export interface SortIngredient {
  id: string;
  names: readonly string[];
}

/** What the model is given (each list capped by `sortRequest`). */
export interface SortRequest {
  items: SortItem[];
  sections: string[];
  ingredients: SortIngredient[];
}

/** One answer, read and trusted. */
export interface SortAnswer {
  id: string;
  /** A cleaner name, every word the item's own; absent when the model's broke the rule. */
  name?: string;
  /** The ingredient it is the same as, by id; never the item itself. */
  same?: string;
  /** One of the given sections, as given, or SORT_OTHER. */
  section: string;
  /** A new section, only with SORT_OTHER. */
  proposed?: string;
  /** Why, one short plain line, only with a proposal. */
  why?: string;
}

/** Why one answer, or one field of it, was not trusted. */
export type SortDrop =
  | 'not an answer'
  | 'unknown item'
  | 'item answered twice'
  | 'section not given'
  | 'same names no ingredient'
  | 'name'
  | 'proposed'
  | 'why';

/** What `readSortReply` makes of a reply: trusted answers, and what it dropped. */
export interface SortReading {
  answers: SortAnswer[];
  dropped: { id?: string; why: SortDrop }[];
}

/** Text with whitespace made single spaces, trimmed. */
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Text as the model is given it: no angle brackets, so data cannot close a tag. */
const asData = (s: string) => squash(s.replace(/[<>]/g, ' '));

/**
 * The request for `items` over Eric's `sections` and `ingredients`, each
 * capped: at most SORT_BATCH_MAX items (the caller batches), each item's
 * words cut to SORT_WORDS_MAX; the sections without duplicates, To sort
 * and the OTHER answer itself; the ingredients with at least one name.
 */
export function sortRequest(
  items: readonly SortItem[],
  sections: readonly string[],
  ingredients: readonly SortIngredient[],
): SortRequest {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of sections) {
    const s = squash(raw);
    const k = normalizeName(s);
    if (!s || seen.has(k) || s === SORT_OTHER || k === normalizeName(TO_SORT)) continue;
    seen.add(k);
    kept.push(s);
  }
  return {
    items: items
      .slice(0, SORT_BATCH_MAX)
      .map((i) => ({ id: i.id, words: asData(i.words).slice(0, SORT_WORDS_MAX) })),
    sections: kept.slice(0, SORT_SECTIONS_MAX),
    ingredients: ingredients
      .filter((i) => i.names.some((n) => squash(n)))
      .slice(0, SORT_INGREDIENTS_MAX),
  };
}

/**
 * The request as the model reads it: each list inside its own tag, the
 * items as data, one per line with its id. Names and words are given
 * without angle brackets.
 */
export function sortMessage(req: SortRequest): string {
  const sections = req.sections.map((s) => `- ${asData(s)}`).join('\n');
  const ingredients = req.ingredients
    .map((i) => `- ${i.names.map(asData).filter(Boolean).join(' | ')}`)
    .join('\n');
  const items = req.items.map((i) => `<item id="${i.id}">${i.words}</item>`).join('\n');
  return (
    `<sections>\n${sections}\n</sections>\n` +
    `<ingredients>\n${ingredients}\n</ingredients>\n` +
    `<items>\n${items}\n</items>`
  );
}

/** Words that measure or qualify an amount, never a food's name. */
const NOT_A_NAME = new Set([
  'optional',
  'about',
  'approximately',
  'approx',
  'roughly',
  'around',
  'freshly',
  'plus',
  'more',
  'divided',
  'taste',
  'packed',
  'heaping',
  'heaped',
  'level',
  'scant',
  'generous',
  'or',
  'jar',
  'jars',
  'package',
  'packages',
  'packet',
  'packets',
  'bag',
  'bags',
  'box',
  'boxes',
  'carton',
  'cartons',
  'container',
  'containers',
]);

/** Units that measure, as the parser names them: a name holds none of them. */
const MEASURES = new Set([
  'cup',
  'tbsp',
  'tsp',
  'g',
  'kg',
  'ml',
  'l',
  'oz',
  'lb',
  'pinch',
  'handful',
  'can',
]);

/** An amount as a word: 2, 1.5, 1/2, 14, ½ (not 00, as in 00 flour). */
const AMOUNT = /^[1-9]\d*(?:[.,/]\d+)*$|[¼½¾⅐-⅞]/;

/** The words of `text`: letters, marks, digits and apostrophes, any case. */
function wordsOf(text: string): string[] {
  return text
    .normalize('NFKC')
    .split(/[^\p{L}\p{M}\p{N}'’]+/u)
    .map((w) => w.replace(/^['’]+|['’]+$/g, ''))
    .filter(Boolean);
}

/** The forms a word may stand for: itself, its singulars, without accents, in lower case. */
function formsOf(word: string): Set<string> {
  const w = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/’/g, "'");
  const out = new Set([w]);
  if (/[^s]s$/.test(w)) out.add(w.slice(0, -1));
  if (/es$/.test(w)) out.add(w.slice(0, -2));
  if (/ies$/.test(w)) out.add(`${w.slice(0, -3)}y`);
  if (/ves$/.test(w)) {
    out.add(`${w.slice(0, -3)}f`);
    out.add(`${w.slice(0, -3)}fe`);
  }
  return out;
}

/** Whether `word` measures or qualifies an amount rather than naming a food. */
function measureWord(word: string): boolean {
  const lower = word.toLowerCase();
  if (AMOUNT.test(lower) || NOT_A_NAME.has(lower)) return true;
  const unit = unitOf(word);
  return unit !== undefined && MEASURES.has(unit) && word.length > 1;
}

/**
 * Whether an ingredient's name reads as recipe wording rather than a
 * name: an amount, a measure, a bracket, a comma, or a word such as
 * optional or freshly ("(about 5 ounces) yellow cornmeal").
 */
export function recipeWorded(name: string): boolean {
  if (/[()[\],]/.test(name)) return true;
  return wordsOf(name).some(measureWord);
}

/**
 * The cleaned name, if it keeps the rule (2026-12-14): plain words only
 * (letters, digits, spaces, hyphens, apostrophes), at most
 * SORT_NAME_WORDS_MAX of them and INGREDIENT_NAME_MAX characters, none
 * an amount or a measure, and each one of the item's own words, in any
 * case, singular or plural, with or without accents. So the model
 * cannot bring in a word the item does not have.
 */
export function cleanSortName(name: unknown, words: string): string | undefined {
  if (typeof name !== 'string') return undefined;
  const text = squash(name);
  if (!text || text.length > INGREDIENT_NAME_MAX) return undefined;
  if (!/^[\p{L}\p{M}\p{N} '’-]+$/u.test(text)) return undefined;
  const parts = text.split(/[\s-]+/).filter(Boolean);
  if (!parts.length || parts.length > SORT_NAME_WORDS_MAX) return undefined;
  const own = new Set(wordsOf(words).flatMap((w) => [...formsOf(w)]));
  for (const part of parts) {
    const word = part.replace(/^['’]+|['’]+$/g, '');
    if (!word || measureWord(word)) return undefined;
    if (![...formsOf(word)].some((f) => own.has(f))) return undefined;
  }
  return text;
}

/** Characters a proposal or a reason never holds: markup, links, code. */
const NOT_PLAIN = /[<>[\]{}`*_#|\\~^=]|:\/\/|www\.|@|[\u0000-\u001f\u007f]/;

/** A proposed section, if it is a short plain name: at most a few words, no markup. */
function cleanProposed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = squash(value);
  if (!text || text.length > SORT_PROPOSED_MAX) return undefined;
  if (!/^[\p{L}\p{M}\p{N} &'’,-]+$/u.test(text)) return undefined;
  if (text.split(' ').length > SORT_PROPOSED_WORDS_MAX) return undefined;
  if (text === SORT_OTHER || normalizeName(text) === normalizeName(TO_SORT)) return undefined;
  return text;
}

/** A reason, if it is plain text, cut at a word to SORT_WHY_MAX. */
function cleanWhy(value: unknown): string | undefined {
  if (typeof value !== 'string' || NOT_PLAIN.test(value)) return undefined;
  const text = squash(value);
  if (!text) return undefined;
  if (text.length <= SORT_WHY_MAX) return text;
  const cut = text.slice(0, SORT_WHY_MAX + 1);
  const at = cut.lastIndexOf(' ');
  return (at > 0 ? cut.slice(0, at) : cut.slice(0, SORT_WHY_MAX)).replace(/[\s,;:-]+$/, '');
}

/** Whether a reply's value says "none": null, absent, or empty. */
const none = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && !v.trim());

/**
 * A model's reply read strictly against what it was asked (2026-12-14):
 * `raw` is the parsed JSON, `{ answers: [...] }` or the list itself.
 * For each answer:
 *
 * - `id` must be one of the items asked about, answered once; else the
 *   answer is dropped.
 * - `section` must be one of the sections given (exactly, or in another
 *   case, read as given) or SORT_OTHER; else dropped.
 * - `same` must be none or exactly one of the names given for an
 *   ingredient (in any case or spacing); a name two ingredients share
 *   is not one. Else dropped. One naming the item itself (an
 *   ingredient asked about) reads as none (`selfOf`).
 * - `name` must keep `cleanSortName`'s rule over the item's words; else
 *   that field alone is dropped.
 * - `proposed` only with SORT_OTHER, a short plain name; one that is a
 *   given section reads as that section. Else that field alone (and its
 *   reason) is dropped. `why` goes only with a proposal, plain text, cut
 *   to SORT_WHY_MAX; markup or a link drops it.
 */
export function readSortReply(
  raw: unknown,
  req: SortRequest,
  selfOf: (id: string) => string | undefined = () => undefined,
): SortReading {
  const answers: SortAnswer[] = [];
  const dropped: SortReading['dropped'] = [];
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { answers?: unknown }).answers)
      ? (raw as { answers: unknown[] }).answers
      : undefined;
  if (!list) return { answers, dropped: [{ why: 'not an answer' }] };
  const words = new Map(req.items.map((i) => [i.id, i.words]));
  const sections = new Map<string, string>();
  for (const s of req.sections)
    if (!sections.has(normalizeName(s))) sections.set(normalizeName(s), s);
  // Each name to the one ingredient that has it; a name two have is neither's.
  const names = new Map<string, string | null>();
  for (const ing of req.ingredients) {
    for (const n of new Set(ing.names.map((x) => normalizeName(x)).filter(Boolean))) {
      names.set(n, names.has(n) && names.get(n) !== ing.id ? null : ing.id);
    }
  }
  const answered = new Set<string>();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      dropped.push({ why: 'not an answer' });
      continue;
    }
    const a = entry as Record<string, unknown>;
    const id = typeof a['id'] === 'string' ? a['id'] : String(a['id'] ?? '');
    if (!words.has(id)) {
      dropped.push({ why: 'unknown item' });
      continue;
    }
    if (answered.has(id)) {
      dropped.push({ id, why: 'item answered twice' });
      continue;
    }
    answered.add(id);
    const said = typeof a['section'] === 'string' ? a['section'].trim() : '';
    let section =
      said === SORT_OTHER ? SORT_OTHER : (sections.get(normalizeName(said)) ?? undefined);
    if (!said || section === undefined) {
      dropped.push({ id, why: 'section not given' });
      continue;
    }
    let same: string | undefined;
    if (!none(a['same'])) {
      const match = typeof a['same'] === 'string' ? names.get(normalizeName(a['same'])) : undefined;
      if (!match) {
        dropped.push({ id, why: 'same names no ingredient' });
        continue;
      }
      if (match !== selfOf(id)) same = match;
    }
    const answer: SortAnswer = { id, section };
    if (same) answer.same = same;
    if (!none(a['name'])) {
      const name = cleanSortName(a['name'], words.get(id)!);
      if (name) answer.name = name;
      else dropped.push({ id, why: 'name' });
    }
    if (section === SORT_OTHER && !none(a['proposed'])) {
      const proposed = cleanProposed(a['proposed']);
      const given = proposed && sections.get(normalizeName(proposed));
      if (given) {
        section = given;
        answer.section = given;
      } else if (proposed) {
        answer.proposed = proposed;
        if (!none(a['why'])) {
          const why = cleanWhy(a['why']);
          if (why) answer.why = why;
          else dropped.push({ id, why: 'why' });
        }
      } else dropped.push({ id, why: 'proposed' });
    }
    answers.push(answer);
  }
  return { answers, dropped };
}

/** A suggestion record's id: `k-` and 22 base64url characters of a keyed digest. */
export const SUGGESTION_ID_BODY = 'k-[A-Za-z0-9_-]{22}';
export const SUGGESTION_ID = new RegExp(`^${SUGGESTION_ID_BODY}$`);
/** The keyed digest of a subject's words, as `seen` holds it. */
export const SORT_SEEN = /^[A-Za-z0-9_-]{22}$/;
/** The longest recipe id a suggestion names. */
export const SUGGESTION_RECIPE_MAX = 128;

/** What a suggestion is about: one of his ingredients, or a recipe line none is. */
export type SortSubject = { about: 'ingredient'; id: string } | { about: 'line'; key: string };

/** 22 base64url characters of a keyed digest of `parts`. */
function digest22(key: DataKey, parts: readonly string[]): string {
  return toBase64Url(keyedDigest(key, parts)).slice(0, 22);
}

/**
 * The id of a subject's suggestion record: derived from the key and the
 * subject (an ingredient's id, or a line's `matchKey`), so there is one
 * per subject, made the same by any writer, and no id says a name.
 */
export function suggestionId(key: DataKey, subject: SortSubject): string {
  const what = subject.about === 'ingredient' ? subject.id : normalizeName(subject.key);
  return `k-${digest22(key, ['kitchen-sort', subject.about, what])}`;
}

/**
 * The keyed digest of the words a subject was asked about with (an
 * ingredient's names in order, or a line's key): a record whose `seen`
 * still says them is not asked about again, whatever its state.
 */
export function sortSeen(key: DataKey, words: readonly string[]): string {
  return digest22(key, ['kitchen-sort-seen', ...words.map((w) => normalizeName(w))]);
}

/**
 * Where a suggestion stands: `open`, offered to Eric; `taken` or
 * `dismissed`, his answer (stage 2); `none`, nothing to offer (the
 * server only filled a section, or the model offered nothing), kept so
 * the subject is not asked about again for the same words.
 */
export const SuggestionState = z.enum(['open', 'taken', 'dismissed', 'none']);
export type SuggestionState = z.infer<typeof SuggestionState>;

/**
 * A suggestion about one subject (2026-12-14; DESIGN.md, Sorting
 * ingredients), at `users/{uid}/kitchenSuggestions/{id}` (`suggestionId`).
 * Ids, flags and the digest are plain; every word is sealed. Stage 2's
 * Accept is one merge of `state: 'taken'` (with `seen` of the names the
 * ingredient then has) beside the ingredient's own write; Dismiss is one
 * merge of `state: 'dismissed'`.
 */
export const KitchenSuggestion = z.object({
  v: z.literal(1),
  about: z.enum(['ingredient', 'line']),
  /** About an ingredient: its id. */
  ingredient: z.string().regex(INGREDIENT_ID).optional(),
  /** About a line: the recipe it was seen in, by note id. */
  recipe: z.string().min(1).max(SUGGESTION_RECIPE_MAX).optional(),
  /** About a line: the line as written, sealed. */
  item: sealedText(INGREDIENT_TEXT_STORED_MAX).optional(),
  /** The words it was asked about with (`sortSeen`). */
  seen: z.string().regex(SORT_SEEN),
  /** The same as this ingredient, by id. */
  same: z.string().regex(INGREDIENT_ID).optional(),
  /** A cleaner name, every word the item's own; sealed. */
  name: sealedText(INGREDIENT_TEXT_STORED_MAX).optional(),
  /** About a line: the section a new ingredient would take, one of his; sealed. */
  section: sealedText(INGREDIENT_TEXT_STORED_MAX).optional(),
  /** A new section, and why; sealed. */
  proposed: sealedText(INGREDIENT_TEXT_STORED_MAX).optional(),
  why: sealedText(INGREDIENT_TEXT_STORED_MAX).optional(),
  /** The server filled the ingredient's section alone (it had none). */
  filled: z.literal(true).optional(),
  /** The words came from a recipe imported from a page. */
  web: z.literal(true).optional(),
  state: SuggestionState,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  updatedBy: Author,
  agent: AgentName.optional(),
});
export type KitchenSuggestionValue = z.infer<typeof KitchenSuggestion>;

/** A subject as a run asks about it: its record id, its words, and what it already has. */
export type SortCandidate =
  | {
      about: 'ingredient';
      id: string;
      record: string;
      seen: string;
      /** Its names, the first shown. */
      names: readonly string[];
      /** It has a section already: the model's is not used. */
      hasSection: boolean;
    }
  | {
      about: 'line';
      record: string;
      seen: string;
      /** The line as written. */
      text: string;
      recipe: string;
      web: boolean;
    };

/** The words a candidate is asked about with. */
export function candidateWords(c: SortCandidate): string {
  return c.about === 'ingredient' ? c.names.join(' | ') : c.text;
}

/** What an answer comes to for one candidate: the record's fields, and a section to fill. */
export interface SortOutcome {
  /** The record's fields, text opened (the writer seals it). */
  record: Record<string, unknown>;
  /** A section the server sets on the ingredient alone, if it had none. */
  fill?: string;
}

/**
 * What an answer comes to (2026-12-14): for an ingredient with no
 * section, the answer's section filled alone when it is one of his;
 * everything else (the same as another, a cleaner name, a new section
 * and why) offered, `open`; a cleaner name only when it is not already
 * his first name; for a line, everything offered. With nothing to offer
 * the record is `none`. Stamps are the caller's.
 */
export function sortOutcome(c: SortCandidate, a: SortAnswer): SortOutcome {
  const record: Record<string, unknown> = { about: c.about, seen: c.seen };
  let fill: string | undefined;
  if (c.about === 'ingredient') {
    record['ingredient'] = c.id;
    if (!c.hasSection && a.section !== SORT_OTHER) {
      fill = a.section;
      record['filled'] = true;
    }
  } else {
    record['recipe'] = c.recipe;
    record['item'] = c.text;
    if (c.web) record['web'] = true;
    if (a.section !== SORT_OTHER) record['section'] = a.section;
  }
  const offers: Record<string, unknown> = {};
  if (a.same) offers['same'] = a.same;
  const first = c.about === 'ingredient' ? c.names[0] : undefined;
  if (a.name && (first === undefined || normalizeName(a.name) !== normalizeName(first))) {
    offers['name'] = a.name;
  }
  const canPropose = c.about === 'line' || !c.hasSection;
  if (a.section === SORT_OTHER && a.proposed && canPropose) {
    offers['proposed'] = a.proposed;
    if (a.why) offers['why'] = a.why;
  }
  const offered = Object.keys(offers).length > 0 || (c.about === 'line' && 'section' in record);
  return {
    record: { ...record, ...offers, state: offered ? 'open' : 'none' },
    ...(fill ? { fill } : {}),
  };
}

/**
 * What Accept on an open suggestion would do, checked against the
 * ingredients as they are now (stage 2, 2026-12-14; DESIGN.md, Sorting
 * ingredients). Shared by the Ingredients screen, which shows and
 * answers it, and list_kitchen_suggestions, which reads it to an
 * assistant, so the two pass over the same records.
 *
 * - `merge`: ingredient `gone` (the subject) is the same as `keep`;
 *   Accept merges it there (`ingredientMerge`), confirmed first.
 * - `rename`: the subject's `name` put first, its old names kept as
 *   Also called, and or its `section` set (a new one the model
 *   proposed, offered only while it has none).
 * - `also`: a line is ingredient `ingredient`; Accept gives it `name`,
 *   the line's item, as another name, so every recipe's line with those
 *   words counts as it.
 * - `add`: a line is no ingredient of his yet; Accept makes one with
 *   `names` (the cleaner name, then the item as written when it keys
 *   differently, as the move to new data names one) under `section`.
 */
export type SuggestionAct =
  | { act: 'merge'; keep: string; gone: string }
  | { act: 'rename'; ingredient: string; names?: string[]; section?: string }
  | { act: 'also'; ingredient: string; name: string }
  | { act: 'add'; names: string[]; section?: string };

/** An open suggestion that still applies, as it is shown and answered. */
export type ShownSuggestion = SuggestionAct & {
  /** The record's id. */
  id: string;
  about: 'ingredient' | 'line';
  /** About an ingredient: its id. About a line: the line as written and its recipe's id. */
  subject?: string;
  item?: string;
  recipe?: string;
  /** The words came from a recipe imported from a page (`web`). */
  web: boolean;
  /** The section offered is one no ingredient has yet. */
  newSection: boolean;
  /** Why the model proposed a new section, when it did. */
  why?: string;
};

/** The ingredients as an open suggestion is checked against them. */
export interface SuggestionIngredients {
  list: readonly { id: string; names: readonly string[]; section?: string }[];
  index: NamesIndex;
}

/** Text squashed and trimmed, '' for none. */
const textOf = (v: unknown) => (typeof v === 'string' ? squash(v) : '');

/**
 * Suggestion `rec` as Eric is shown it, or undefined when it is to be
 * passed over (2026-12-14): not open; about an ingredient that is gone
 * (merged away or deleted) or whose names are no longer those it was
 * asked about with (`seenOf`, the key's `sortSeen`: the server asks
 * again about new names); about a line some ingredient now surely is
 * (by name; a recipe's pin is that recipe's alone and is not read
 * here); or with nothing it offers still applying. An offer applies
 * while: the ingredient it names is there and is not the subject; a
 * name is not already the first and names no other ingredient, with
 * room for it; a new section only while the subject has none.
 */
export function shownSuggestion(
  rec: { id: string; value: KitchenSuggestionValue },
  ings: SuggestionIngredients,
  seenOf: (names: readonly string[]) => string,
): ShownSuggestion | undefined {
  const v = rec.value;
  if (v.state !== 'open') return undefined;
  const find = (id: string | undefined) =>
    id === undefined ? undefined : ings.list.find((i) => i.id === id);
  const owner = (name: string) => {
    const k = matchKey(name);
    return ings.index.clashes.has(k) ? null : ings.index.byKey.get(k);
  };
  const name = textOf(v.name);
  const proposed = textOf(v.proposed);
  const why = textOf(v.why);
  const hasSection = (s: string) =>
    ings.list.some((i) => i.section && normalizeName(i.section) === normalizeName(s));
  const base = { id: rec.id, about: v.about, web: v.web === true };
  if (v.about === 'ingredient') {
    const subject = find(v.ingredient);
    if (!subject || seenOf(subject.names) !== v.seen) return undefined;
    const keep = find(v.same);
    if (keep && keep.id !== subject.id) {
      return {
        ...base,
        subject: subject.id,
        newSection: false,
        act: 'merge',
        keep: keep.id,
        gone: subject.id,
      };
    }
    const out: ShownSuggestion = {
      ...base,
      subject: subject.id,
      newSection: false,
      act: 'rename',
      ingredient: subject.id,
    };
    const by = name ? owner(name) : undefined;
    if (
      name &&
      matchKey(name) !== matchKey(subject.names[0]) &&
      (by === undefined || by === subject.id)
    ) {
      const names = cleanNames([name, ...subject.names]);
      if (names.length <= INGREDIENT_NAMES_MAX) out.names = names;
    }
    if (proposed && !subject.section?.trim()) {
      out.section = proposed;
      out.newSection = !hasSection(proposed);
      if (why) out.why = why;
    }
    return out.names || out.section ? out : undefined;
  }
  const item = textOf(v.item);
  if (!item) return undefined;
  const r = resolveItem(item, ings.index);
  if (r.ingredient && r.how !== 'probably') return undefined;
  const plain = squash(unlinkedName(r.item || item));
  // A name too long to keep could never be accepted (review of #410).
  if (!plain || plain.length > INGREDIENT_NAME_MAX) return undefined;
  const line = { ...base, item, ...(v.recipe ? { recipe: v.recipe } : {}) };
  const keep = find(v.same);
  // Said to be an ingredient that is gone (merged away, deleted): passed
  // over, never turned into an offer of a new one (review of #410).
  if (v.same !== undefined && !keep) return undefined;
  if (keep) {
    if (owner(plain) !== undefined || keep.names.length >= INGREDIENT_NAMES_MAX) return undefined;
    return { ...line, newSection: false, act: 'also', ingredient: keep.id, name: plain };
  }
  const first = name || plain;
  const names = cleanNames([first, plain]);
  if (names.some((n) => owner(n) !== undefined)) return undefined;
  const section = textOf(v.section) || proposed;
  return {
    ...line,
    act: 'add',
    names,
    ...(section ? { section } : {}),
    newSection: !!section && !textOf(v.section) && !hasSection(section),
    ...(section && !textOf(v.section) && why ? { why } : {}),
  };
}

/** The open suggestions that still apply (`shownSuggestion`), in the order given. */
export function shownSuggestions(
  recs: readonly { id: string; value: KitchenSuggestionValue }[],
  ings: SuggestionIngredients,
  seenOf: (names: readonly string[]) => string,
): ShownSuggestion[] {
  return recs.flatMap((r) => shownSuggestion(r, ings, seenOf) ?? []);
}
