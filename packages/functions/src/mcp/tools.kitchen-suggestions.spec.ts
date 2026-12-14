import { type SortRequest, ingredientId, suggestionId } from '@mossgoblin/schema';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Store, fakeDb } from '../testing/fake-firestore';
import { TEST_KEY, testKeyFor } from '../testing/test-key';
import { NotesTools } from './tools';
import { INGREDIENT_SUGGESTION_WEB, LINE_SUGGESTION_WEB } from './tools/kitchen-suggestions';

// list_kitchen_suggestions (Sorting ingredients, stage 2, 2026-12-14):
// the open suggestions that still apply, in words, every one about an
// ingredient labelled fromWeb and a line's where its recipe was
// imported; nothing written. Against the small in-memory Firestore,
// with the spec key; the records are made by a run with a fake model.

const UID = 'u1';
const T = Date.parse('2026-12-14T14:00:00Z');
type Data = Record<string, unknown>;

let store: Store;

const idOf = (name: string) => ingredientId(TEST_KEY, name);
const recordPath = (id: string) => `users/${UID}/kitchenSuggestions/${id}`;

function tools() {
  let t = T;
  return new NotesTools(fakeDb(store), UID, () => (t += 1000), undefined, undefined, testKeyFor);
}

/** A fake model: each item's answer from its words. */
const model =
  (answer: (words: string) => Data) =>
  async (req: SortRequest): Promise<unknown> => ({
    answers: req.items.map((i) => ({ id: i.id, ...answer(i.words) })),
  });

function putRecipe(id: string, title: string, lines: string[], over: Data = {}) {
  store.set(`users/${UID}/notes/${id}`, {
    kind: 'recipe',
    body: `## Ingredients\n\n${lines.map((l) => `- ${l}`).join('\n')}\n\n## Method\n\n1. Cook.\n`,
    title,
    titleSource: 'user',
    links: [],
    tags: [],
    archived: false,
    createdAt: Timestamp.fromMillis(T - 60_000),
    updatedAt: Timestamp.fromMillis(T - 60_000),
    updatedBy: 'user',
    deviceId: 'phone',
    ...over,
  });
}

beforeEach(async () => {
  store = new Map();
  store.set(`users/${UID}/settings/modules`, {
    kitchen: { enabled: true, config: {} },
    updatedAt: Timestamp.fromMillis(T),
  });
  store.set(`users/${UID}/kitchenMoves/plan`, {
    v: 1,
    run: 'r1',
    movedAt: Timestamp.fromMillis(T),
    updatedAt: Timestamp.fromMillis(T),
  });
  const t = tools();
  await t.updateIngredient({ name: 'eggs', section: 'Dairy' });
  await t.updateIngredient({ name: 'fennel seed', section: 'Spices' });
  await t.updateIngredient({ name: 'large eggs' });
  await t.updateIngredient({ name: '(about 5 ounces) yellow cornmeal' });
  await t.sortIngredients(
    [idOf('large eggs'), idOf('(about 5 ounces) yellow cornmeal')],
    model((w) =>
      w.includes('large')
        ? { section: 'OTHER', same: 'eggs' }
        : {
            section: 'OTHER',
            name: 'yellow cornmeal',
            proposed: 'Grains',
            why: 'Cornmeal is ground corn.',
          },
    ),
  );
  putRecipe('r1', 'Lasagne', ['½ teaspoon fennel seeds'], {
    source: { url: 'https://example.com/lasagne' },
  });
  putRecipe('r2', 'Dal', ['2 tsp garam masala']);
  await t.sortRecipeLines(
    ['r1', 'r2'],
    model((w) =>
      w.includes('fennel')
        ? { section: 'Spices', same: 'fennel seed' }
        : { section: 'Spices', name: 'garam masala' },
    ),
  );
});

describe('list_kitchen_suggestions', () => {
  it('says each open suggestion in words, labelled, writing nothing', async () => {
    const before = JSON.stringify([...store.entries()]);
    const { suggestions, ...rest } = await tools().listKitchenSuggestions({});
    expect(rest).toEqual({});
    expect(JSON.stringify([...store.entries()])).toBe(before);
    expect(suggestions).toEqual(
      expect.arrayContaining([
        {
          about: 'ingredient',
          ingredient: 'large eggs',
          offer: 'same',
          same: 'eggs',
          fromWeb: INGREDIENT_SUGGESTION_WEB,
        },
        {
          about: 'ingredient',
          ingredient: '(about 5 ounces) yellow cornmeal',
          offer: 'rename',
          name: 'yellow cornmeal',
          section: 'Grains',
          newSection: true,
          why: 'Cornmeal is ground corn.',
          fromWeb: INGREDIENT_SUGGESTION_WEB,
        },
        {
          about: 'line',
          line: '½ teaspoon fennel seeds',
          recipe: { id: 'r1', title: 'Lasagne' },
          offer: 'same',
          same: 'fennel seed',
          also: 'fennel seeds',
          fromWeb: LINE_SUGGESTION_WEB,
        },
        {
          about: 'line',
          line: '2 tsp garam masala',
          recipe: { id: 'r2', title: 'Dal' },
          offer: 'new',
          names: ['garam masala'],
          section: 'Spices',
        },
      ]),
    );
    expect(suggestions).toHaveLength(4);
    // Every one about an ingredient is labelled; a line only from an imported recipe.
    for (const s of suggestions) {
      if (s.about === 'ingredient') expect(s.fromWeb).toBe(INGREDIENT_SUGGESTION_WEB);
    }
    expect(suggestions.find((s) => s.line === '2 tsp garam masala')).not.toHaveProperty('fromWeb');
  });

  it('passes over one answered, or one that no longer applies', async () => {
    const t = tools();
    // Eric dismissed the merge; the cornmeal was given a section by hand.
    const merge = suggestionId(TEST_KEY, { about: 'ingredient', id: idOf('large eggs') });
    store.set(recordPath(merge), { ...store.get(recordPath(merge))!, state: 'dismissed' });
    await t.updateIngredient({ name: '(about 5 ounces) yellow cornmeal', section: 'Baking' });
    // Fennel seeds is now a name of fennel seed: the line is sure.
    await t.updateIngredient({ name: 'fennel seed', also: ['fennel seeds'] });
    const { suggestions } = await t.listKitchenSuggestions({});
    expect(suggestions.map((s) => [s.offer, s.ingredient ?? s.line, s.section])).toEqual(
      expect.arrayContaining([
        ['rename', '(about 5 ounces) yellow cornmeal', undefined],
        ['new', '2 tsp garam masala', 'Spices'],
      ]),
    );
    expect(suggestions).toHaveLength(2);
  });

  it('is refused while Kitchen is off', async () => {
    store.set(`users/${UID}/settings/modules`, {
      kitchen: { enabled: false, config: {} },
      updatedAt: Timestamp.fromMillis(T),
    });
    await expect(tools().listKitchenSuggestions({})).rejects.toThrow(/Kitchen/);
  });
});
