import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { type NeedRow, TO_SORT, type WeekList } from '@mossgoblin/schema';
import { BOUGHT_OPEN_KEY, ComputedList } from './computed-list';
import { ShoppingService } from './shopping.service';

// The computed list's screen (#392 stage 4a, 2026-12-06), over a stand-in
// ShoppingService: what it draws and which act each control makes.

const need = (r: Partial<NeedRow> & { key: string; words: string; section: string }): NeedRow => ({
  kind: 'need',
  dishes: ['Shakshuka (Mon)'],
  dishKeys: ['Mon-dinner-x'],
  lines: [`${r.words} (Shakshuka (Mon))`],
  state: 'open',
  ...r,
});

function weekList(rows: NeedRow[], enough: NeedRow[] = []): WeekList {
  const names = [...new Set(rows.map((r) => r.section))];
  const sections = names.map((name) => ({ name, rows: rows.filter((r) => r.section === name) }));
  return { sections, enough, rows: sections.flatMap((s) => s.rows) };
}

function setup(list: WeekList | undefined, missed: string[] = []) {
  localStorage.removeItem(BOUGHT_OPEN_KEY);
  const shopping = {
    list: signal(list),
    missed: signal(missed),
    weekly: vi.fn(() => false),
    everyWeek: vi.fn((): string | undefined => undefined),
    tick: vi.fn(() => undefined),
    skip: vi.fn(() => undefined),
    want: vi.fn(() => undefined),
    addOwn: vi.fn((): string | undefined => undefined),
    moveSection: vi.fn(() => undefined),
    done: vi.fn(() => ({ cleared: { 'i-onions': { state: 'bought' } }, outcome: { done: [] } })),
    undo: vi.fn(() => undefined),
  };
  TestBed.configureTestingModule({
    imports: [ComputedList],
    providers: [provideRouter([]), { provide: ShoppingService, useValue: shopping }],
  });
  const fixture = TestBed.createComponent(ComputedList);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  return { fixture, el, shopping };
}

/** Opens a row's More, by its words. */
function more(
  el: HTMLElement,
  fixture: { detectChanges(): void },
  words: string,
): HTMLButtonElement {
  const b = button(el, `More for ${words}`)!;
  b.click();
  fixture.detectChanges();
  return b;
}

const button = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name,
  ) as HTMLButtonElement | undefined;

describe('ComputedList (#392 stage 4a)', () => {
  const onions = need({ key: 'i-onions', words: '2 onions', section: 'Produce' });
  const milk = need({ key: 'i-milk', words: 'quart milk', measure: '3 cups', section: 'Dairy' });
  const zaatar = need({ key: 'i-x', words: "1 tbsp za'atar", section: TO_SORT, item: "za'atar" });
  const eggs = need({ key: 'i-eggs', words: '6 eggs', section: 'Dairy', have: true });

  afterEach(() => localStorage.removeItem(BOUGHT_OPEN_KEY));

  it('says the list is opening until it has', () => {
    const { el } = setup(undefined);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Opening the list');
  });

  it('draws each section’s rows, the measure small, To sort last with a link in More', () => {
    const { el, fixture } = setup(weekList([milk, onions, zaatar]));
    expect([...el.querySelectorAll('h2')].map((h) => h.textContent!.trim())).toEqual([
      'Dairy',
      'Produce',
      TO_SORT,
    ]);
    const labels = [...el.querySelectorAll('label.tick')].map((l) => l.textContent!.trim());
    expect(labels.map((l) => l.replace(/\s+/g, ' '))).toEqual([
      'quart milk 3 cups',
      '2 onions',
      "1 tbsp za'atar",
    ]);
    expect(el.querySelector('label.tick small.measure')?.textContent?.trim()).toBe('3 cups');
    // A row is its tick and More, nothing else, until More opens
    // (2026-12-14); the headings carry no buttons.
    expect(el.querySelector('a[aria-label^="Sort"]')).toBeNull();
    expect(button(el, 'Move Dairy up')).toBeUndefined();
    more(el, fixture, "1 tbsp za'atar");
    const sort = el.querySelector('a[aria-label^="Sort"]') as HTMLAnchorElement;
    expect(sort.getAttribute('href')).toContain('/kitchen/ingredients?add=za');
  });

  it('ticks a row with its whole row; More holds the dishes, Don’t need and Every week', () => {
    const { el, fixture, shopping } = setup(weekList([onions]));
    const box = el.querySelector('input[type="checkbox"]') as HTMLInputElement;
    box.click();
    expect(shopping.tick).toHaveBeenCalledWith(onions, true);
    const toggle = button(el, 'More for 2 onions')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(button(el, "Don't need 2 onions")).toBeUndefined();
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const acts = el.querySelector<HTMLElement>(`#${toggle.getAttribute('aria-controls')}`)!;
    expect(acts.getAttribute('role')).toBe('group');
    expect(acts.querySelector('.lines')?.textContent).toContain('2 onions (Shakshuka (Mon))');
    button(el, "Don't need 2 onions")!.click();
    expect(shopping.skip).toHaveBeenCalledWith(onions, true);
  });

  it('closes More with Escape, focus back on it, and one More open at a time', async () => {
    const { el, fixture } = setup(
      weekList([onions, need({ key: 'i-g', words: 'garlic', section: 'Produce' })]),
    );
    const first = more(el, fixture, '2 onions');
    const second = more(el, fixture, 'garlic');
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(second.getAttribute('aria-expanded')).toBe('true');
    button(el, "Don't need garlic")!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    expect(second.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('.acts')).toBeNull();
    expect(document.activeElement).toBe(second);
  });

  it('folds what is bought into Bought, closed, with Done shopping and Undo beside it', () => {
    const { el, fixture, shopping } = setup(weekList([{ ...onions, state: 'bought' }, milk]));
    const fold = el.querySelector<HTMLButtonElement>('#computed-bought')!;
    expect(fold.textContent!.trim()).toBe('Bought (1)');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    const rows = el.querySelector<HTMLElement>(`#${fold.getAttribute('aria-controls')}`)!;
    expect(rows.hidden).toBe(true);
    // Done shopping is there while Bought is closed.
    expect(button(el, 'Done shopping')).toBeDefined();
    fold.click();
    fixture.detectChanges();
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(rows.hidden).toBe(false);
    const got = el.querySelector('.got input') as HTMLInputElement;
    expect(got.checked).toBe(true);
    got.click();
    expect(shopping.tick).toHaveBeenCalledWith({ ...onions, state: 'bought' }, false);
    button(el, 'Done shopping')!.click();
    fixture.detectChanges();
    expect(shopping.done).toHaveBeenCalled();
    button(el, 'Undo')!.click();
    expect(shopping.undo).toHaveBeenCalledWith({ 'i-onions': { state: 'bought' } });
  });

  it('remembers on this device whether Bought is open', () => {
    const first = setup(weekList([{ ...onions, state: 'bought' }]));
    first.el.querySelector<HTMLButtonElement>('#computed-bought')!.click();
    expect(localStorage.getItem(BOUGHT_OPEN_KEY)).toBe('true');
    first.fixture.destroy();
    TestBed.resetTestingModule();
    localStorage.setItem(BOUGHT_OPEN_KEY, 'true');
    const shopping = {
      list: signal(weekList([{ ...onions, state: 'bought' }])),
      missed: signal([]),
      weekly: vi.fn(() => false),
    };
    TestBed.configureTestingModule({
      imports: [ComputedList],
      providers: [provideRouter([]), { provide: ShoppingService, useValue: shopping }],
    });
    const again = TestBed.createComponent(ComputedList);
    again.detectChanges();
    const fold = (again.nativeElement as HTMLElement).querySelector('#computed-bought')!;
    expect(fold.getAttribute('aria-expanded')).toBe('true');
  });

  it('puts a row not needed under Not needed, with Need it', () => {
    const { el, shopping } = setup(weekList([{ ...onions, state: 'skipped' }, milk]));
    // Not on the list itself: only milk is.
    expect(
      [...el.querySelectorAll('.list ul[aria-labelledby^="computed-"] label.tick')].length,
    ).toBe(1);
    const fold = el.querySelector<HTMLButtonElement>('#computed-bought')!;
    expect(fold.textContent!.trim()).toBe('Not needed (1)');
    expect(el.querySelector('ul[aria-label="Not needed"]')?.textContent).toContain('2 onions');
    // Its fold is a heading, as the sections are.
    expect(fold.parentElement?.tagName).toBe('H2');
    button(el, 'Need 2 onions after all')!.click();
    expect(shopping.skip).toHaveBeenCalledWith({ ...onions, state: 'skipped' }, false);
  });

  it('lists Check you have enough with Put on the list', () => {
    const { el, shopping } = setup(weekList([onions], [eggs]));
    expect(el.querySelector('#computed-enough-head')?.textContent).toBe('Check you have enough');
    button(el, 'Put 6 eggs on the list')!.click();
    expect(shopping.want).toHaveBeenCalledWith(eggs);
  });

  it('adds his own item with its section, and says a refusal', () => {
    const { el, fixture, shopping } = setup(weekList([onions]));
    const [text, section] = [...el.querySelectorAll('form.add input')] as HTMLInputElement[];
    text.value = 'candles';
    section.value = 'Party';
    button(el, 'Add')!.click();
    expect(shopping.addOwn).toHaveBeenCalledWith('candles', 'Party');
    expect(text.value).toBe('');
    shopping.addOwn.mockReturnValueOnce('Say what to add.');
    button(el, 'Add')!.click();
    fixture.detectChanges();
    expect(el.textContent).toContain('Say what to add.');
  });

  it('moves a section in Reorder sections, never past either end, To sort not in it', async () => {
    const { el, fixture, shopping } = setup(weekList([milk, onions, zaatar]));
    button(el, 'Reorder sections')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('computed-reorder-head');
    expect(el.querySelector('section[aria-label="List"]')).toBeNull();
    expect(button(el, `Move ${TO_SORT} up`)).toBeUndefined();
    expect(button(el, 'Move Dairy up')!.disabled).toBe(true);
    expect(button(el, 'Move Produce down')!.disabled).toBe(true);
    button(el, 'Move Produce up')!.click();
    expect(shopping.moveSection).toHaveBeenCalledWith('Produce', -1, ['Dairy', 'Produce']);
    button(el, 'Done')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(el.querySelector('section[aria-label="List"]')).not.toBeNull();
    expect(document.activeElement).toBe(button(el, 'Reorder sections'));
  });

  it('offers Reorder sections only with two sections to order', () => {
    const { el } = setup(weekList([onions, zaatar]));
    expect(button(el, 'Reorder sections')).toBeUndefined();
  });

  // Review of #399 (2026-12-06): focus never falls to the page, the
  // status line is there from the start, and what is short is said.
  describe('focus and what it says', () => {
    const garlic = need({ key: 'i-garlic', words: '3 cloves garlic', section: 'Produce' });

    it('has its status line from the start, empty', () => {
      const { el } = setup(weekList([onions]));
      const status = el.querySelector('[role="status"]')!;
      expect(status.textContent!.trim()).toBe('');
    });

    it('moves focus after a tick to the next row, else the next heading, else the add field', async () => {
      const { el, fixture, shopping } = setup(weekList([milk, onions, garlic]));
      const box = (key: string) => el.querySelector<HTMLInputElement>(`[id="tick-${key}"]`)!;
      box('i-garlic').click();
      shopping.list.set(weekList([milk, onions, { ...garlic, state: 'bought' }]));
      await fixture.whenStable();
      expect(document.activeElement).toBe(box('i-onions'));
      box('i-onions').click();
      shopping.list.set(
        weekList([milk, { ...onions, state: 'bought' }, { ...garlic, state: 'bought' }]),
      );
      await fixture.whenStable();
      // Produce is gone: the heading of the section before it, Dairy.
      expect(document.activeElement?.textContent?.trim()).toBe('Dairy');
      box('i-milk').click();
      shopping.list.set(
        weekList([
          { ...milk, state: 'bought' },
          { ...onions, state: 'bought' },
          { ...garlic, state: 'bought' },
        ]),
      );
      await fixture.whenStable();
      expect(document.activeElement?.id).toBe('computed-add');
    });

    // Since 2026-12-14 Don't need takes the row off the list, to Not
    // needed, so focus goes on as after a tick, and Need it brings it
    // back with focus on it.
    it("moves focus on after Don't need, and back to the row after Need it", async () => {
      const { el, fixture, shopping } = setup(weekList([onions, garlic]));
      more(el, fixture, '2 onions');
      button(el, "Don't need 2 onions")!.click();
      shopping.list.set(weekList([{ ...onions, state: 'skipped' }, garlic]));
      await fixture.whenStable();
      expect(document.activeElement?.id).toBe('tick-i-garlic');
      expect(el.querySelector('[role="status"]')!.textContent).toContain(
        '2 onions: not needed this week.',
      );
      el.querySelector<HTMLButtonElement>('#computed-bought')!.click();
      fixture.detectChanges();
      button(el, 'Need 2 onions after all')!.click();
      // The cache's snapshot brings the row back a moment later.
      await fixture.whenStable();
      await new Promise((done) => setTimeout(done, 120));
      shopping.list.set(weekList([onions, garlic]));
      fixture.detectChanges();
      await new Promise((done) => setTimeout(done, 120));
      expect(document.activeElement?.id).toBe('tick-i-onions');
    });

    it('moves focus after an untick to the next bought row, else back to the row', async () => {
      const { el, fixture, shopping } = setup(
        weekList([
          { ...onions, state: 'bought' },
          { ...garlic, state: 'bought' },
        ]),
      );
      el.querySelector<HTMLButtonElement>('#computed-bought')!.click();
      fixture.detectChanges();
      const box = (key: string) => el.querySelector<HTMLInputElement>(`[id="tick-${key}"]`)!;
      box('i-onions').click();
      shopping.list.set(weekList([onions, { ...garlic, state: 'bought' }]));
      await fixture.whenStable();
      expect(document.activeElement).toBe(box('i-garlic'));
      box('i-garlic').click();
      shopping.list.set(weekList([onions, garlic]));
      await fixture.whenStable();
      expect(document.activeElement).toBe(box('i-garlic'));
      expect(box('i-garlic').checked).toBe(false);
    });

    // Review of #408 (2026-12-14): the target can be on the screen
    // before the cache's snapshot, on an element the snapshot removes.
    it('waits for a late snapshot before focusing what the act redraws', async () => {
      const late = async (fixture: { detectChanges(): void }, list: WeekList) => {
        await new Promise((done) => setTimeout(done, 120));
        shopping.list.set(list);
        fixture.detectChanges();
        await new Promise((done) => setTimeout(done, 200));
      };
      const { el, fixture, shopping } = setup(weekList([onions, milk]));
      // Don't need on Produce's only row: its own heading is computed-0
      // until the snapshot, and Dairy's after.
      more(el, fixture, '2 onions');
      button(el, "Don't need 2 onions")!.click();
      await fixture.whenStable();
      await late(fixture, weekList([{ ...onions, state: 'skipped' }, milk]));
      expect(document.activeElement?.textContent?.trim()).toBe('Dairy');
      expect(document.activeElement?.isConnected).toBe(true);
      // Untick the only bought row: tick-<key> is its box in Bought
      // until the snapshot, and its box on the list after.
      shopping.list.set(weekList([{ ...onions, state: 'bought' }, milk]));
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('#computed-bought')!.click();
      fixture.detectChanges();
      el.querySelector<HTMLInputElement>('[id="tick-i-onions"]')!.click();
      await fixture.whenStable();
      await late(fixture, weekList([onions, milk]));
      const box = el.querySelector<HTMLInputElement>('[id="tick-i-onions"]')!;
      expect(document.activeElement).toBe(box);
      expect(box.checked).toBe(false);
    });

    it('moves focus to Undo after Done shopping, and says the list is cleared', async () => {
      const { el, fixture } = setup(weekList([{ ...onions, state: 'bought' }]));
      button(el, 'Done shopping')!.click();
      await fixture.whenStable();
      expect(document.activeElement).toBe(button(el, 'Undo'));
      expect(el.querySelector('[role="status"]')!.textContent).toContain('List cleared.');
    });

    it('keeps focus on a section’s button as it moves, or on its other one at an end', async () => {
      const { el, fixture, shopping } = setup(weekList([milk, onions]));
      button(el, 'Reorder sections')!.click();
      fixture.detectChanges();
      button(el, 'Move Produce up')!.click();
      shopping.list.set(weekList([onions, milk]));
      await fixture.whenStable();
      // Produce reaches the top, where Up is disabled: its Down.
      expect(document.activeElement).toBe(button(el, 'Move Produce down'));
      expect(el.querySelector('[role="status"]')!.textContent).toContain('Produce moved up');
    });

    it('says which slots could not be read, and the bought rows the week wants more of', () => {
      const { el, fixture } = setup(
        weekList([
          { ...onions, more: true, reopened: ['Quiche (Tue)'] },
          { ...milk, kind: 'own', notWeekly: true, lines: [] },
        ]),
        ['Tue lunch', 'Wed dinner'],
      );
      expect(el.textContent).toContain('2 dishes could not be read (Tue lunch, Wed dinner)');
      // Exceptions stay on the row, More closed.
      expect(el.textContent).toContain('Bought, and more is wanted now.');
      expect(el.textContent).toContain('Bought, and wanted again for Quiche (Tue).');
      expect(el.textContent).toContain('not every week yet');
      more(el, fixture, 'quart milk');
      expect(el.textContent).toContain('Every week puts it on each week');
    });

    it("puts a row on every week's list from its More", () => {
      const { el, fixture, shopping } = setup(weekList([onions]));
      more(el, fixture, '2 onions');
      button(el, 'Every week: 2 onions')!.click();
      expect(shopping.everyWeek).toHaveBeenCalledWith(onions, true);
    });
  });
});
