import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  type DataKey,
  IngredientDef,
  KitchenSuggestionDef,
  type RecordData,
  sealRecord,
  sortSeen,
} from '@mossgoblin/schema';
import type { User } from 'firebase/auth';
import { AuthService } from '../auth.service';
import { ModulesService } from '../modules/modules.service';
import { NoteKeyService } from '../notes/note-key.service';
import { STORAGE } from '../platform/platform';
import { FakeDb, fakeStamp, provideFakeDb } from '../testing/fake-db';
import { FakeModules } from '../testing/fakes';
import { TEST_NOTE_KEY } from '../testing/sealed';
import { IngredientsService } from './ingredients.service';
import { KitchenSuggestionsService } from './kitchen-suggestions.service';

// The suggestions from sorting Kitchen's ingredients, stage 2
// (2026-12-14): the open ones read through the records store and shown
// while they apply; Accept and Dismiss each one merge of the record,
// Accept beside the ingredient writes that already exist.

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

const EGGS = 'i-' + 'E'.repeat(22);
const LARGE = 'i-' + 'L'.repeat(22);
const CORN = 'i-' + 'C'.repeat(22);
const FENNEL = 'i-' + 'F'.repeat(22);
const S_LARGE = 'k-' + 'L'.repeat(22);
const S_CORN = 'k-' + 'C'.repeat(22);
const S_LINE = 'k-' + 'N'.repeat(22);
const S_NEW = 'k-' + 'W'.repeat(22);
const S_DONE = 'k-' + 'D'.repeat(22);

const at = fakeStamp(1_000);

function ingredient(id: string, names: string[], section?: string): [string, RecordData] {
  return [
    `users/u1/ingredients/${id}`,
    {
      v: 1,
      ...sealRecord(IngredientDef, TEST_NOTE_KEY, 'u1', id, {
        names,
        ...(section ? { section } : {}),
      }),
      createdAt: at,
      updatedAt: at,
      updatedBy: 'user',
    },
  ];
}

function suggestion(id: string, data: RecordData): [string, RecordData] {
  return [
    `users/u1/kitchenSuggestions/${id}`,
    {
      v: 1,
      ...sealRecord(KitchenSuggestionDef, TEST_NOTE_KEY, 'u1', id, data),
      createdAt: at,
      updatedAt: at,
      updatedBy: 'claude',
      agent: 'Mossgoblin',
    },
  ];
}

const seen = (names: string[]) => sortSeen(TEST_NOTE_KEY, names);

function seed(): Record<string, RecordData> {
  return Object.fromEntries([
    ingredient(EGGS, ['eggs'], 'Dairy'),
    ingredient(LARGE, ['large eggs']),
    ingredient(CORN, ['(about 5 ounces) yellow cornmeal']),
    ingredient(FENNEL, ['fennel seed'], 'Spices'),
    suggestion(S_LARGE, {
      about: 'ingredient',
      ingredient: LARGE,
      seen: seen(['large eggs']),
      same: EGGS,
      state: 'open',
    }),
    suggestion(S_CORN, {
      about: 'ingredient',
      ingredient: CORN,
      seen: seen(['(about 5 ounces) yellow cornmeal']),
      name: 'yellow cornmeal',
      proposed: 'Grains',
      why: 'Cornmeal is ground corn.',
      state: 'open',
    }),
    suggestion(S_LINE, {
      about: 'line',
      recipe: 'r1',
      item: '½ teaspoon fennel seeds',
      seen: seen(['fennel seeds']),
      same: FENNEL,
      web: true,
      state: 'open',
    }),
    suggestion(S_NEW, {
      about: 'line',
      recipe: 'r1',
      item: '2 tsp garam masala',
      seen: seen(['garam masala']),
      section: 'Spices',
      state: 'open',
    }),
    // Answered already: never shown.
    suggestion(S_DONE, {
      about: 'ingredient',
      ingredient: CORN,
      seen: seen(['(about 5 ounces) yellow cornmeal']),
      name: 'cornmeal',
      state: 'dismissed',
    }),
  ]);
}

function setup(opts: { key?: DataKey; kitchen?: boolean } = {}) {
  const db = new FakeDb();
  for (const [path, data] of Object.entries(seed())) db.server.set(path, data);
  const key = signal<DataKey | undefined>(opts.key);
  const modules = new FakeModules();
  modules.set('kitchen', opts.kitchen ?? true);
  TestBed.configureTestingModule({
    providers: [
      ...provideFakeDb(db),
      { provide: NoteKeyService, useValue: { key, unconfigured: signal(false) } },
      { provide: AuthService, useValue: { user: signal({ uid: 'u1' } as User) } },
      { provide: ModulesService, useValue: modules },
      { provide: STORAGE, useValue: memoryStorage() },
    ],
  });
  const suggestions = TestBed.inject(KitchenSuggestionsService);
  const ingredients = TestBed.inject(IngredientsService);
  TestBed.tick();
  return { db, key, suggestions, ingredients };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  TestBed.tick();
};

const stored = (db: FakeDb, id: string) => db.server.get(`users/u1/kitchenSuggestions/${id}`)!;
const byId = (s: KitchenSuggestionsService, id: string) => s.shown().find((x) => x.id === id)!;

describe('KitchenSuggestionsService (Sorting ingredients, stage 2)', () => {
  it('reads nothing while Kitchen is off', () => {
    const { db } = setup({ key: TEST_NOTE_KEY, kitchen: false });
    expect(db.listenDocs).not.toHaveBeenCalledWith(
      'users/u1/kitchenSuggestions',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it('reads only the open ones, and shows none before the key is here', async () => {
    const { db, key, suggestions } = setup();
    await settle();
    expect(db.listenDocs).toHaveBeenCalledWith(
      'users/u1/kitchenSuggestions',
      { where: [['state', '==', 'open']] },
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(suggestions.shown()).toEqual([]);
    key.set(TEST_NOTE_KEY);
    await settle();
    expect(suggestions.shown().map((s) => [s.id, s.act])).toEqual([
      [S_CORN, 'rename'],
      [S_LINE, 'also'],
      [S_NEW, 'add'],
      [S_LARGE, 'merge'],
    ]);
    expect(byId(suggestions, S_LINE).web).toBe(true);
  });

  it('dismisses with one merge of the record, nothing else written', async () => {
    const { db, suggestions } = setup({ key: TEST_NOTE_KEY });
    await settle();
    const before = db.writes.length;
    expect(suggestions.dismiss(byId(suggestions, S_LARGE))).toBeUndefined();
    await settle();
    const writes = db.writes.slice(before);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ merge: true });
    expect(stored(db, S_LARGE)).toMatchObject({ state: 'dismissed', updatedBy: 'user' });
    expect(stored(db, S_LARGE)).not.toHaveProperty('agent');
    expect(suggestions.shown().map((s) => s.id)).not.toContain(S_LARGE);
    // The ingredient is as it was.
    expect(db.server.get(`users/u1/ingredients/${LARGE}`)).toBeDefined();
  });

  it('accepts a merge: the ingredient folded in and the record taken, in one batch', async () => {
    const { db, suggestions, ingredients } = setup({ key: TEST_NOTE_KEY });
    await settle();
    const commits = db.commit.mock.calls.length;
    expect(suggestions.accept(byId(suggestions, S_LARGE))).toBeUndefined();
    await settle();
    expect(db.commit.mock.calls.length).toBe(commits + 1);
    expect(db.server.get(`users/u1/ingredients/${LARGE}`)).toBeUndefined();
    expect(ingredients.find(EGGS)?.names).toEqual(['eggs', 'large eggs']);
    expect(stored(db, S_LARGE)).toMatchObject({ state: 'taken', updatedBy: 'user' });
    expect(suggestions.shown().map((s) => s.id)).not.toContain(S_LARGE);
  });

  it('accepts a cleaner name and a new section, with seen of the names it then has', async () => {
    const { db, suggestions, ingredients } = setup({ key: TEST_NOTE_KEY });
    await settle();
    expect(suggestions.accept(byId(suggestions, S_CORN))).toBeUndefined();
    await settle();
    expect(ingredients.find(CORN)).toMatchObject({
      names: ['yellow cornmeal', '(about 5 ounces) yellow cornmeal'],
      section: 'Grains',
    });
    expect(stored(db, S_CORN)).toMatchObject({
      state: 'taken',
      seen: seen(['yellow cornmeal', '(about 5 ounces) yellow cornmeal']),
    });
    // Its words stay sealed.
    expect(JSON.stringify(db.server.get(`users/u1/ingredients/${CORN}`))).not.toContain('Grains');
  });

  it("accepts a line: another name for the one it is, or a new one under the model's section", async () => {
    const { db, suggestions, ingredients } = setup({ key: TEST_NOTE_KEY });
    await settle();
    expect(suggestions.accept(byId(suggestions, S_LINE))).toBeUndefined();
    await settle();
    expect(ingredients.find(FENNEL)?.names).toEqual(['fennel seed', 'fennel seeds']);
    expect(stored(db, S_LINE)).toMatchObject({ state: 'taken', seen: seen(['fennel seeds']) });
    expect(suggestions.accept(byId(suggestions, S_NEW))).toBeUndefined();
    await settle();
    expect(ingredients.named('garam masala')).toMatchObject({
      names: ['garam masala'],
      section: 'Spices',
    });
    expect(stored(db, S_NEW)).toMatchObject({ state: 'taken' });
    expect(suggestions.shown()).toHaveLength(2);
  });

  it('passes over one whose ingredient changed since', async () => {
    const { suggestions, ingredients } = setup({ key: TEST_NOTE_KEY });
    await settle();
    // A name added by hand: the names it was asked about are gone.
    expect(ingredients.update(LARGE, { names: ['large eggs', 'jumbo eggs'] })).toBeUndefined();
    // A section set by hand: a new section no longer applies, the name still does.
    expect(ingredients.update(CORN, { section: 'Baking' })).toBeUndefined();
    await settle();
    expect(suggestions.shown().map((s) => s.id)).not.toContain(S_LARGE);
    expect(byId(suggestions, S_CORN)).not.toHaveProperty('section');
  });
});
