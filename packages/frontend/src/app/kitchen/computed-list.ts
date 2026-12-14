import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { LIST_TEXT_MAX, type NeedRow, TO_SORT } from '@mossgoblin/schema';
import { Icon } from '../home/icon';
import { LocalStore } from '../platform/local-store';
import { UNDO_MS } from '../shopping/list-view';
import { ShoppingService } from './shopping.service';

/** Whether Bought is open on this device (2026-12-14): a convenience, kept here only. */
export const BOUGHT_OPEN_KEY = 'goblin.shoppingBoughtOpen';

/**
 * The computed grocery list (#392 stage 4a, 2026-12-06), for a gardener
 * whose list has moved: the week's rows by section in his order, each
 * row a whole-row tap target to tick it bought; what is ticked sinks to
 * Bought, and Done shopping puts it on hand and clears it, with Undo.
 * Check you have enough lists what is on hand that the week wants, with
 * Put on the list; To sort, what no ingredient surely is or one with no
 * section. His own items are added here, with a section if he likes.
 * Every act is a merge through the persistent cache (ShoppingService),
 * never awaited.
 *
 * Since the review of #399 (2026-12-06): a row or his item can be put
 * on every week's list; a row bought that the week now wants more of,
 * or that is a staple not yet every week, says so; dishes whose recipe
 * could not be read are said, by slot. Focus never falls to the page:
 * after a tick it goes to the next row (the next section's heading
 * when the row was its section's last, the add field when none is
 * left), and Done shopping moves it to Undo. The status line is there
 * from the start, empty, so what it says is announced.
 *
 * A list to shop from, one hand, glancing (Eric, 2026-12-14: "This is
 * awful"): a row is its tick, its words and its measure small beside
 * them, and More, which opens under the row as the podcast queue's More
 * does: the dishes' lines, Don't need, Every week and, under To sort,
 * Sort it; Escape or a press elsewhere closes it. A note that is an
 * exception (bought and wanted again, more wanted, not every week yet)
 * stays on the row. Bought and Not needed fold away at the foot, closed
 * by default as this device last left them, in the concept header's
 * fold, with Done shopping beside it; a tick is undone there, and Need
 * it puts a row back. Don't need moves the row out, so focus goes on as
 * after a tick. Sections are plain headings; Reorder sections, at the
 * foot, turns the list into its sections with Move up and Move down
 * and Done, as Arrange Home turns Home into its tiles.
 */
@Component({
  selector: 'app-computed-list',
  imports: [Icon, RouterLink],
  host: { '(document:pointerdown)': 'outside($event)' },
  template: `
    @if (shopping.list(); as list) {
      <p class="muted said" role="status">{{ said() }}</p>
      @if (reordering()) {
        <section class="reorder" aria-labelledby="computed-reorder-head">
          <div class="reorder-head">
            <h2 id="computed-reorder-head" tabindex="-1">Reorder sections</h2>
            <button type="button" class="primary" (click)="stopReordering()">Done</button>
          </div>
          <ol aria-labelledby="computed-reorder-head">
            @for (name of order(); track name; let first = $first, last = $last) {
              <li>
                <span class="section-name">{{ name }}</span>
                <button
                  type="button"
                  [id]="'up:' + name"
                  [attr.aria-label]="'Move ' + name + ' up'"
                  [disabled]="first"
                  (click)="move(name, -1)"
                >
                  Up
                </button>
                <button
                  type="button"
                  [id]="'down:' + name"
                  [attr.aria-label]="'Move ' + name + ' down'"
                  [disabled]="last"
                  (click)="move(name, 1)"
                >
                  Down
                </button>
              </li>
            }
          </ol>
          @if (open().length > order().length) {
            <p class="muted">To sort stays last.</p>
          }
        </section>
      } @else {
        @if (shopping.missed().length; as n) {
          <p class="muted short">
            {{ n === 1 ? '1 dish' : n + ' dishes' }} could not be read ({{
              shopping.missed().join(', ')
            }}): what {{ n === 1 ? 'it needs is' : 'they need is' }} not on the list. Open
            {{ n === 1 ? 'its recipe' : 'their recipes' }} on this device, or check the plan.
          </p>
        }
        <section class="list" aria-label="List">
          @for (section of open(); track section.name; let i = $index) {
            <h2 [id]="'computed-' + i" tabindex="-1">{{ section.name }}</h2>
            @if (section.name === toSort) {
              <p class="muted aside">
                Not sure which ingredient these are, or not yet filed. Sort one and it files itself.
              </p>
            }
            <ul [attr.aria-labelledby]="'computed-' + i">
              @for (row of section.rows; track row.key) {
                <li>
                  <div class="row">
                    <label class="tick">
                      <input
                        type="checkbox"
                        [id]="'tick-' + row.key"
                        [checked]="false"
                        (change)="tick(row, true)"
                      />
                      <span class="what"
                        ><span class="words">{{ row.words }}</span>
                        @if (row.measure) {
                          <small class="measure">{{ ' ' + row.measure }}</small>
                        }
                      </span>
                    </label>
                    <button
                      type="button"
                      class="more"
                      [id]="'more-' + row.key"
                      [attr.aria-label]="'More for ' + row.words"
                      [attr.aria-expanded]="menu() === row.key"
                      [attr.aria-controls]="menu() === row.key ? 'acts-' + row.key : null"
                      (click)="toggleMenu(row.key)"
                      (keydown.escape)="closeMenu(row.key)"
                    >
                      <app-icon name="more" [size]="22" />
                    </button>
                  </div>
                  @if (row.reopened?.length) {
                    <p class="note">Bought, and wanted again for {{ row.reopened!.join(', ') }}.</p>
                  }
                  @if (row.more) {
                    <p class="note">Bought, and more is wanted now.</p>
                  }
                  @if (row.notWeekly) {
                    <p class="note">A staple, not every week yet.</p>
                  }
                  @if (menu() === row.key) {
                    <div
                      class="acts"
                      role="group"
                      [id]="'acts-' + row.key"
                      [attr.aria-label]="'More for ' + row.words"
                      (keydown.escape)="closeMenu(row.key)"
                    >
                      @if (row.lines.length) {
                        <ul class="lines" [attr.aria-label]="'Dishes that want ' + row.words">
                          @for (line of row.lines; track $index) {
                            <li>{{ line }}</li>
                          }
                        </ul>
                      }
                      @if (row.notWeekly) {
                        <p class="muted">
                          From your old list's staples: Kitchen could not tell which ingredient it
                          is. Every week puts it on each week's list.
                        </p>
                      }
                      <div class="buttons">
                        <button
                          type="button"
                          [attr.aria-label]="'Don\\'t need ' + row.words"
                          (click)="skip(row, true)"
                        >
                          Don't need
                        </button>
                        <button
                          type="button"
                          [attr.aria-label]="'Every week: ' + row.words"
                          [attr.aria-pressed]="shopping.weekly(row)"
                          (click)="everyWeek(row)"
                        >
                          Every week
                        </button>
                        @if (section.name === toSort && row.kind !== 'own') {
                          <a
                            routerLink="/kitchen/ingredients"
                            [queryParams]="
                              row.ingredient
                                ? { open: row.ingredient }
                                : { add: row.item ?? row.words }
                            "
                            [attr.aria-label]="'Sort ' + row.words + ' in Ingredients'"
                            >Sort it</a
                          >
                        }
                      </div>
                    </div>
                  }
                </li>
              }
            </ul>
          }
          @if (!open().length && (got().length || skipped().length)) {
            <p class="muted">Everything on the list is bought or not needed.</p>
          }
          @if (got().length || skipped().length) {
            <div class="foot">
              <h2 class="fold-head">
                <button
                  type="button"
                  class="fold"
                  id="computed-bought"
                  aria-controls="computed-bought-rows"
                  [attr.aria-expanded]="boughtOpen()"
                  (click)="toggleBought()"
                >
                  <span class="fold-text">{{ foldText() }}</span>
                  <span class="chevron" aria-hidden="true"></span>
                </button>
              </h2>
              @if (got().length) {
                <button type="button" class="done" (click)="done()">Done shopping</button>
              }
            </div>
            <div id="computed-bought-rows" [hidden]="!boughtOpen()">
              @if (got().length) {
                @if (skipped().length) {
                  <h3 class="sub">Bought</h3>
                }
                <ul aria-label="Bought" class="got">
                  @for (row of got(); track row.key) {
                    <li>
                      <label class="tick">
                        <input
                          type="checkbox"
                          [id]="'tick-' + row.key"
                          checked
                          (change)="tick(row, false)"
                        />
                        <span class="what"
                          ><span class="words">{{ row.words }}</span>
                          @if (row.measure) {
                            <small class="measure">{{ ' ' + row.measure }}</small>
                          }
                        </span>
                      </label>
                    </li>
                  }
                </ul>
              }
              @if (skipped().length) {
                @if (got().length) {
                  <h3 class="sub">Not needed</h3>
                }
                <ul aria-label="Not needed" class="skipped">
                  @for (row of skipped(); track row.key) {
                    <li class="row">
                      <span class="what"
                        ><span class="words">{{ row.words }}</span>
                        @if (row.measure) {
                          <small class="measure">{{ ' ' + row.measure }}</small>
                        }
                      </span>
                      <button
                        type="button"
                        [id]="'need-' + row.key"
                        [attr.aria-label]="'Need ' + row.words + ' after all'"
                        (click)="skip(row, false)"
                      >
                        Need it
                      </button>
                    </li>
                  }
                </ul>
              }
            </div>
          }
          @if (cleared()) {
            <p class="cleared">
              <button type="button" id="computed-undo" (click)="undo()">Undo</button>
            </p>
          }
          @if (!open().length && !got().length && !skipped().length) {
            <p class="muted">Nothing to buy yet. Plan a dinner, or add an item here.</p>
          }
        </section>
        @if (list.enough.length) {
          <section class="enough" aria-labelledby="computed-enough-head">
            <h2 id="computed-enough-head">Check you have enough</h2>
            <p class="muted aside">On hand, and this week's dishes want them.</p>
            <ul aria-label="Check you have enough">
              @for (r of list.enough; track r.key) {
                <li>
                  <div class="what">
                    <span class="words">{{ r.words }}</span>
                    <small class="measure">{{ wants(r) }}</small>
                  </div>
                  <button
                    type="button"
                    [attr.aria-label]="'Put ' + r.words + ' on the list'"
                    (click)="want(r)"
                  >
                    Put on the list
                  </button>
                </li>
              }
            </ul>
          </section>
        }
        <form class="add" (submit)="$event.preventDefault(); addOwn(text, section)">
          <label class="text">
            Add an item
            <input
              #text
              id="computed-add"
              name="text"
              autocomplete="off"
              enterkeyhint="done"
              [attr.maxlength]="textMax"
              placeholder="birthday candles"
            />
          </label>
          <label>
            Section, if you like
            <input #section name="section" autocomplete="off" list="computed-list-sections" />
          </label>
          <button type="submit">Add</button>
        </form>
        <datalist id="computed-list-sections">
          @for (s of order(); track s) {
            <option [value]="s"></option>
          }
        </datalist>
        @if (order().length > 1) {
          <button
            type="button"
            id="computed-reorder"
            class="reorder-open"
            (click)="startReordering()"
          >
            Reorder sections
          </button>
        }
      }
    } @else {
      <p class="muted" role="status">Opening the list…</p>
    }
  `,
  styles: `
    .said {
      margin: var(--space-2) 0 0;
    }
    .said:empty {
      margin: 0;
    }
    h2 {
      font-size: 15px;
      margin: var(--space-3) 0 0;
    }
    ul,
    ol {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    li {
      border-bottom: 1px solid var(--rule);
    }
    .row {
      display: flex;
      align-items: center;
      gap: var(--space-1);
    }
    /* The whole row but More ticks it; the label's own margin is not
       the row's (styles.css gives every label one). */
    .tick {
      flex: 1;
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-height: 44px;
      min-width: 0;
      margin: 0;
      padding: 2px 0;
      cursor: pointer;
    }
    .tick input {
      width: 22px;
      height: 22px;
      margin: 0;
      flex: none;
      accent-color: var(--accent);
    }
    .what {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .measure {
      color: var(--quiet);
      font-size: 13px;
      white-space: nowrap;
    }
    /* More, as the podcast queue's: an icon, 44 px, no box until open. */
    .more {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 44px;
      height: 44px;
      padding: 0;
      color: var(--quiet);
      background: transparent;
      border: 0;
      border-radius: var(--radius-control);
    }
    .more[aria-expanded='true'] {
      color: var(--ink);
      background: var(--chip-bg);
    }
    .note {
      margin: -6px 0 6px calc(22px + var(--space-2));
      color: var(--quiet);
      font-size: 13px;
    }
    .acts {
      display: grid;
      gap: var(--space-2);
      padding: 0 0 var(--space-2) calc(22px + var(--space-2));
    }
    .acts .muted {
      margin: 0;
    }
    .lines {
      font-size: 14px;
    }
    .lines li {
      border: 0;
      overflow-wrap: anywhere;
    }
    .buttons {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-2);
    }
    .buttons a {
      display: inline-flex;
      align-items: center;
      min-height: 44px;
      padding: 0 var(--space-1);
    }
    /* Bought's fold, as the concept header's (#287). */
    .foot {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      margin-top: var(--space-4);
    }
    .fold-head {
      flex: 1;
      min-width: 0;
      margin: 0;
      font: inherit;
    }
    .fold {
      width: 100%;
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-width: 0;
      min-height: 44px;
      padding: var(--space-1) var(--space-2);
      font-size: 14px;
      text-align: left;
      color: var(--ink);
      background: none;
      border: var(--border) solid var(--rule);
      border-radius: var(--radius-control);
    }
    .fold-text {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chevron {
      flex: none;
      width: 8px;
      height: 8px;
      border-right: 1.6px solid currentColor;
      border-bottom: 1.6px solid currentColor;
      transform: translateY(-2px) rotate(45deg);
    }
    .fold[aria-expanded='true'] .chevron {
      transform: translateY(2px) rotate(-135deg);
    }
    .done {
      flex: none;
      font: inherit;
      padding: 8px 14px;
      min-height: 44px;
      border: 0;
      border-radius: var(--radius-pill);
      color: var(--on-accent);
      background: var(--accent);
      cursor: pointer;
    }
    h3.sub {
      font-size: 14px;
      color: var(--quiet);
      margin: var(--space-2) 0 0;
    }
    .got .words,
    .skipped .words {
      color: var(--quiet);
    }
    .skipped li {
      justify-content: space-between;
      min-height: 44px;
    }
    .cleared {
      margin-top: var(--space-3);
    }
    .cleared button {
      min-height: 44px;
    }
    .enough {
      margin-top: var(--space-4);
    }
    .enough li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2);
      min-height: 44px;
      padding: 2px 0;
    }
    .enough .what {
      display: grid;
    }
    .enough .measure {
      white-space: normal;
    }
    .enough button {
      flex: none;
    }
    .aside {
      margin: 0 0 var(--space-1);
    }
    .add {
      display: flex;
      flex-wrap: wrap;
      align-items: end;
      gap: var(--space-2);
      margin-top: var(--space-4);
    }
    .add label {
      display: grid;
      gap: 2px;
      flex: 1 1 9rem;
      margin: 0;
      font-size: 14px;
    }
    .add input {
      min-height: 44px;
      min-width: 0;
      font: inherit;
    }
    .add button {
      min-height: 44px;
    }
    .reorder-open {
      margin-top: var(--space-4);
    }
    .reorder-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2);
      margin-top: var(--space-3);
    }
    .reorder-head h2 {
      margin: 0;
      font-size: 17px;
    }
    .reorder li {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-height: 52px;
    }
    .section-name {
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .muted {
      color: var(--quiet);
      font-size: 14px;
      overflow-wrap: anywhere;
    }
  `,
})
export class ComputedList {
  protected readonly shopping = inject(ShoppingService);
  private readonly store = inject(LocalStore);
  protected readonly toSort = TO_SORT;
  protected readonly textMax = LIST_TEXT_MAX;
  /** What the last act said: a refusal, or what Done shopping did. */
  protected readonly said = signal('');
  /** The row whose More is open, if any. */
  protected readonly menu = signal<string | undefined>(undefined);
  /** Bought and Not needed shown; closed unless this device last left them open. */
  protected readonly boughtOpen = signal(this.store.get<boolean>(BOUGHT_OPEN_KEY) === true);
  /** Reorder sections is open. */
  protected readonly reordering = signal(false);
  /** What Done shopping took off, while Undo is offered. */
  protected readonly cleared = signal<Record<string, object> | undefined>(undefined);
  private timer?: ReturnType<typeof setTimeout>;
  private refocus?: ReturnType<typeof setTimeout>;
  private readonly injector = inject(Injector);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);

  /** Each section's rows still to buy; sections with none left out. */
  protected readonly open = computed(() =>
    (this.shopping.list()?.sections ?? [])
      .map((s) => ({ name: s.name, rows: s.rows.filter((r) => r.state === 'open') }))
      .filter((s) => s.rows.length),
  );
  /** Every row ticked bought, sunk to Bought. */
  protected readonly got = computed(() =>
    (this.shopping.list()?.rows ?? []).filter((r) => r.state === 'bought'),
  );
  /** Every row he does not need this week, under Not needed. */
  protected readonly skipped = computed(() =>
    (this.shopping.list()?.rows ?? []).filter((r) => r.state === 'skipped'),
  );
  /** The sections that move, in order. */
  protected readonly order = computed(() =>
    this.open()
      .map((s) => s.name)
      .filter((n) => n !== TO_SORT),
  );
  /** The fold's words: how many are bought, and not needed. */
  protected readonly foldText = computed(() =>
    [
      this.got().length ? `Bought (${this.got().length})` : '',
      this.skipped().length
        ? `${this.got().length ? 'not' : 'Not'} needed (${this.skipped().length})`
        : '',
    ]
      .filter(Boolean)
      .join(', '),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      clearTimeout(this.refocus);
    });
  }

  protected tick(row: NeedRow, bought: boolean): void {
    const next = bought ? this.nextFocus(this.open(), row) : this.afterLeaving(row, 'got');
    if (this.menu() === row.key) this.menu.set(undefined);
    const refused = this.shopping.tick(row, bought);
    this.said.set(refused ?? '');
    this.focus(next, refused ? undefined : this.left(row, bought ? 'open' : 'bought'));
  }

  /**
   * True once `row` is no longer in `state` on the list as drawn from:
   * what a focus after an act waits for, since its target can be there
   * beforehand on an element the cache's snapshot then removes (a
   * leaving section's heading, a row's box in Bought; review of #408,
   * 2026-12-14).
   */
  private left(row: NeedRow, state: NeedRow['state']): () => boolean {
    return () => this.shopping.list()?.rows.find((r) => r.key === row.key)?.state !== state;
  }

  /**
   * Where focus goes once `row` leaves `sections`: the next row's box in
   * its section, else the next section's heading, else the one before,
   * else the add field (review of #399, 2026-12-06).
   */
  private nextFocus(
    sections: readonly { name: string; rows: readonly NeedRow[] }[],
    row: NeedRow,
  ): string {
    const at = sections.findIndex((s) => s.rows.some((r) => r.key === row.key));
    if (at === -1) return 'computed-add';
    const rows = sections[at].rows;
    const i = rows.findIndex((r) => r.key === row.key);
    const near = rows[i + 1] ?? rows[i - 1];
    if (near) return `tick-${near.key}`;
    const other = sections[at + 1] ?? sections[at - 1];
    if (other) return `computed-${at + 1 < sections.length ? at : at - 1}`;
    return 'computed-add';
  }

  /**
   * Where focus goes once `row` leaves Bought or Not needed for the
   * list: the next row there, else the fold while it stays, else the
   * row itself, back on the list (2026-12-14).
   */
  private afterLeaving(row: NeedRow, from: 'got' | 'skipped'): string {
    const rows = from === 'got' ? this.got() : this.skipped();
    const i = rows.findIndex((r) => r.key === row.key);
    const near = rows[i + 1] ?? rows[i - 1];
    if (near) return from === 'got' ? `tick-${near.key}` : `need-${near.key}`;
    const rest = from === 'got' ? this.skipped() : this.got();
    if (rest.length) return 'computed-bought';
    return `tick-${row.key}`;
  }

  /**
   * Focuses the element with `id` once the screen has drawn the change.
   * A row coming back to the list (Need it, a tick undone) is drawn
   * only when the cache's snapshot has it, a moment after the act, and
   * a section moved is redrawn then too; so an element missing or
   * disabled, or not yet `ready`, is looked for again for up to a
   * second before the add field takes focus (2026-12-14). Once a wait
   * for `ready` ends, one more turn lets the screen draw what changed
   * before the element is looked for.
   */
  private focus(id: string, ready: () => boolean = () => true): void {
    const find = (x: string) =>
      [...this.host.nativeElement.querySelectorAll<HTMLElement>('[id]')].find((e) => e.id === x);
    clearTimeout(this.refocus);
    let waited = false;
    const attempt = (tries: number) => {
      const el = find(id);
      const is = ready();
      if (is && waited) {
        waited = false;
        this.refocus = setTimeout(() => attempt(tries), 50);
        return;
      }
      if (!is) waited = true;
      if (el && !(el as HTMLButtonElement).disabled && is) return el.focus();
      if (tries > 0) {
        this.refocus = setTimeout(() => attempt(tries - 1), 50);
        return;
      }
      find('computed-add')?.focus();
    };
    afterNextRender(() => attempt(20), { injector: this.injector });
  }

  /** More opens under its row, one at a time, as the podcast queue's does. */
  protected toggleMenu(key: string): void {
    this.menu.set(this.menu() === key ? undefined : key);
  }

  /** Escape: More closes and focus goes back to it. */
  protected closeMenu(key: string): void {
    if (this.menu() !== key) return;
    this.menu.set(undefined);
    this.focus(`more-${key}`);
  }

  /** A press outside the open row's More and what it opened closes it. */
  protected outside(e: Event): void {
    const key = this.menu();
    if (!key) return;
    const target = e.target as Element | null;
    const keep = [`acts-${key}`, `more-${key}`];
    if (keep.some((id) => target?.closest?.(`[id="${CSS.escape(id)}"]`))) return;
    this.menu.set(undefined);
  }

  protected toggleBought(): void {
    const open = !this.boughtOpen();
    this.boughtOpen.set(open);
    this.store.set(BOUGHT_OPEN_KEY, open);
  }

  protected everyWeek(row: NeedRow): void {
    const on = !this.shopping.weekly(row);
    const refused = this.shopping.everyWeek(row, on);
    this.said.set(
      refused ??
        (on ? `${row.words} is on every week's list.` : `${row.words} is no longer every week.`),
    );
  }

  /** Don't need moves the row to Not needed, and Need it back: focus goes on as after a tick. */
  protected skip(row: NeedRow, skipped: boolean): void {
    const next = skipped ? this.nextFocus(this.open(), row) : this.afterLeaving(row, 'skipped');
    this.menu.set(undefined);
    const refused = this.shopping.skip(row, skipped);
    this.said.set(
      refused ??
        (skipped ? `${row.words}: not needed this week.` : `${row.words} is back on the list.`),
    );
    this.focus(next, refused ? undefined : this.left(row, skipped ? 'open' : 'skipped'));
  }

  protected want(row: NeedRow): void {
    this.said.set(this.shopping.want(row) ?? '');
  }

  protected startReordering(): void {
    this.menu.set(undefined);
    this.reordering.set(true);
    this.focus('computed-reorder-head');
  }

  protected stopReordering(): void {
    this.reordering.set(false);
    this.focus('computed-reorder');
  }

  /** A section a place up or down; focus stays on the button, or its other one at an end. */
  protected move(name: string, by: -1 | 1): void {
    const order = this.order();
    const to = order.indexOf(name) + by;
    this.said.set(
      this.shopping.moveSection(name, by, order) ??
        `${name} moved ${by < 0 ? 'up' : 'down'}, to ${to + 1} of ${order.length}.`,
    );
    const end = to <= 0 || to >= order.length - 1;
    const same = by < 0 ? 'up' : 'down';
    const other = by < 0 ? 'down' : 'up';
    // Once the move has landed and is drawn: the cache's snapshot moves the row.
    this.focus(`${end ? other : same}:${name}`, () => this.order().indexOf(name) === to);
  }

  /** What each dish wants of an on-hand row, for Check you have enough. */
  protected wants(row: NeedRow): string {
    return row.lines.join('; ');
  }

  protected addOwn(text: HTMLInputElement, section: HTMLInputElement): void {
    const refused = this.shopping.addOwn(text.value, section.value);
    this.said.set(refused ?? '');
    if (refused) return;
    text.value = '';
    section.value = '';
    text.focus();
  }

  protected done(): void {
    const r = this.shopping.done();
    if ('refused' in r) {
      this.said.set(r.refused);
      return;
    }
    const outcome = r.outcome;
    this.said.set(
      [
        'List cleared.',
        'done' in outcome
          ? outcome.done.length
            ? `On hand: ${outcome.done.join(', ')}.`
            : ''
          : outcome.held,
      ]
        .filter(Boolean)
        .join(' '),
    );
    this.cleared.set(r.cleared);
    this.focus('computed-undo');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.cleared.set(undefined), UNDO_MS);
  }

  /** Puts back what Done shopping took off the list; what went on hand stays, as before. */
  protected undo(): void {
    const cleared = this.cleared();
    if (!cleared) return;
    this.said.set(this.shopping.undo(cleared) ?? 'Put back on the list.');
    this.cleared.set(undefined);
    this.focus('computed-bought');
  }
}
