import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NotesService } from '../notes/notes.service';
import { FakeIngredients, FakeNotes, noteRecord } from '../testing/fakes';
import { type IngredientRow, IngredientsService } from './ingredients.service';
import { KitchenSuggestions } from './kitchen-suggestions';
import { KitchenSuggestionsService, type ShownSuggestion } from './kitchen-suggestions.service';

// Suggestions on the Ingredients screen (Sorting ingredients, stage 2,
// 2026-12-14): each said in words with Accept and Dismiss; a merge is
// confirmed before it is done.

const EGGS = 'i-' + 'E'.repeat(22);
const LARGE = 'i-' + 'L'.repeat(22);
const CORN = 'i-' + 'C'.repeat(22);
const FENNEL = 'i-' + 'F'.repeat(22);

const rows: IngredientRow[] = [
  { id: EGGS, names: ['eggs'], section: 'Dairy', held: false } as IngredientRow,
  { id: LARGE, names: ['large eggs'], held: false } as IngredientRow,
  { id: CORN, names: ['(about 5 ounces) yellow cornmeal'], held: false } as IngredientRow,
  { id: FENNEL, names: ['fennel seed'], section: 'Spices', held: false } as IngredientRow,
];

const merge: ShownSuggestion = {
  id: 'k-merge',
  about: 'ingredient',
  subject: LARGE,
  web: false,
  newSection: false,
  act: 'merge',
  keep: EGGS,
  gone: LARGE,
};
const rename: ShownSuggestion = {
  id: 'k-rename',
  about: 'ingredient',
  subject: CORN,
  web: false,
  newSection: true,
  act: 'rename',
  ingredient: CORN,
  names: ['yellow cornmeal', '(about 5 ounces) yellow cornmeal'],
  section: 'Grains',
  why: 'Cornmeal is ground corn.',
};
const also: ShownSuggestion = {
  id: 'k-also',
  about: 'line',
  item: '½ teaspoon fennel seeds',
  recipe: 'r1',
  web: true,
  newSection: false,
  act: 'also',
  ingredient: FENNEL,
  name: 'fennel seeds',
};
const add: ShownSuggestion = {
  id: 'k-add',
  about: 'line',
  item: '2 tsp garam masala',
  recipe: 'gone',
  web: false,
  newSection: false,
  act: 'add',
  names: ['garam masala'],
  section: 'Spices',
};

async function render(list: ShownSuggestion[]) {
  const ingredients = new FakeIngredients();
  ingredients.list.set(rows);
  const notes = new FakeNotes();
  notes.notes.set([{ ...noteRecord('r1', '## Ingredients\n'), kind: 'recipe', title: 'Dal' }]);
  const shown = signal(list);
  const remove = (s: ShownSuggestion) => shown.set(shown().filter((x) => x.id !== s.id));
  const service = {
    shown,
    accept: vi.fn((s: ShownSuggestion): string | undefined => void remove(s)),
    dismiss: vi.fn((s: ShownSuggestion): string | undefined => void remove(s)),
  };
  TestBed.configureTestingModule({
    imports: [KitchenSuggestions],
    providers: [
      { provide: IngredientsService, useValue: ingredients },
      { provide: NotesService, useValue: notes },
      { provide: KitchenSuggestionsService, useValue: service },
    ],
  });
  const fixture = TestBed.createComponent(KitchenSuggestions);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const button = (name: string) =>
    [...el.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
    );
  const press = async (name: string) => {
    const b = button(name);
    if (!b) throw new Error(`no button ${name}`);
    b.click();
    await fixture.whenStable();
  };
  return { el, fixture, service, button, press };
}

const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim();

describe('KitchenSuggestions', () => {
  it('shows nothing when there is nothing to suggest', async () => {
    const { el } = await render([]);
    expect(el.querySelector('section')).toBeNull();
  });

  it('says each suggestion in plain words', async () => {
    const { el } = await render([merge, rename, also, add]);
    expect(text(el.querySelector('h3'))).toBe('Suggestions');
    const items = [...el.querySelectorAll('li .what')].map(text);
    expect(items).toEqual([
      'large eggs is the same as your eggs.',
      '(about 5 ounces) yellow cornmeal could be called yellow cornmeal, the old name kept ' +
        'as another; it could go under a new section, Grains. Cornmeal is ground corn.',
      '½ teaspoon fennel seeds in Dal is your fennel seed: "fennel seeds" becomes another name ' +
        'for it.',
      // A recipe this device cannot find is left unsaid.
      '2 tsp garam masala could be a new ingredient, garam masala, under Spices.',
    ]);
  });

  it('asks before a merge, and Cancel leaves it', async () => {
    const { el, service, press } = await render([merge]);
    await press('Accept: large eggs');
    expect(service.accept).not.toHaveBeenCalled();
    expect(text(el.querySelector('#confirm-k-merge'))).toBe(
      'Merge large eggs into eggs? Its names and facts move there, and large eggs is removed.',
    );
    await press('Cancel');
    expect(el.querySelector('#confirm-k-merge')).toBeNull();
    await press('Accept: large eggs');
    await press('Merge');
    expect(service.accept).toHaveBeenCalledWith(merge);
    expect(text(el.querySelector('[role="status"]'))).toBe('Merged large eggs into eggs.');
  });

  it('accepts and dismisses at once, and says what it did', async () => {
    const { el, service, press } = await render([rename, add]);
    await press('Accept: (about 5 ounces) yellow cornmeal');
    expect(service.accept).toHaveBeenCalledWith(rename);
    expect(text(el.querySelector('[role="status"]'))).toBe(
      '(about 5 ounces) yellow cornmeal is now called yellow cornmeal, under Grains.',
    );
    await press('Dismiss: 2 tsp garam masala');
    expect(service.dismiss).toHaveBeenCalledWith(add);
    expect(text(el.querySelector('[role="status"]'))).toBe(
      'Dismissed the suggestion for 2 tsp garam masala.',
    );
    expect(el.querySelectorAll('li')).toHaveLength(0);
  });

  it('says why an answer was not made, and keeps the suggestion', async () => {
    const { el, service, press } = await render([also]);
    service.accept.mockImplementationOnce(() => 'Not saved: try again in a moment.');
    await press('Accept: ½ teaspoon fennel seeds');
    expect(text(el.querySelector('[role="status"]'))).toBe('Not saved: try again in a moment.');
    expect(el.querySelectorAll('li')).toHaveLength(1);
  });
});
