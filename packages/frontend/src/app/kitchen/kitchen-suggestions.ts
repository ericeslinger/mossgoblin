import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { plainText } from '@mossgoblin/editor/grammar';
import { NotesService } from '../notes/notes.service';
import { IngredientsService } from './ingredients.service';
import { KitchenSuggestionsService, type ShownSuggestion } from './kitchen-suggestions.service';

/** A suggestion in words: what it is about, and what it proposes. */
interface Said {
  /** The ingredient or the line, shown first and strong. */
  subject: string;
  /** The rest of the sentence, from a space or a comma on. */
  rest: string;
  /** Why the model proposed a new section, when it did. */
  why?: string;
}

/**
 * Suggestions on the Ingredients screen (stage 2 of Sorting
 * ingredients, Eric, 2026-12-14; DESIGN.md, Kitchen): each open one the
 * server's sorting kept, still applying, said in a sentence (what it is
 * about, what it proposes and, for a new section, why), with Accept and
 * Dismiss. Each is one merge of the record beside the ingredient writes
 * that exist (KitchenSuggestionsService), through the persistent cache,
 * never waited on. A merge cannot be undone, so Accept on one asks first
 * in the words the screen's own Merge uses. Shown only when there is one;
 * its status line, there whenever the list is, says what an answer did.
 * After an answer focus goes to the next suggestion's Accept, else to
 * the status line.
 */
@Component({
  selector: 'app-kitchen-suggestions',
  template: `
    @if (suggestions.shown().length || said()) {
      <section class="suggestions" aria-labelledby="suggestions-head">
        @if (suggestions.shown().length) {
          <h3 id="suggestions-head">Suggestions</h3>
          <ul aria-labelledby="suggestions-head">
            @for (s of suggestions.shown(); track s.id) {
              @let w = words(s);
              <li>
                <p class="what" [id]="'say-' + s.id">
                  <strong>{{ w.subject }}</strong
                  >{{ w.rest }}
                  @if (w.why) {
                    <span class="why">{{ w.why }}</span>
                  }
                </p>
                @if (confirming() === s.id && s.act === 'merge') {
                  <p class="what" [id]="'confirm-' + s.id">
                    Merge {{ nameOf(s.gone) }} into {{ nameOf(s.keep) }}? Its names and facts move
                    there, and {{ nameOf(s.gone) }} is removed.
                  </p>
                  <div class="acts">
                    <button
                      type="button"
                      class="primary"
                      [id]="'merge-' + s.id"
                      [attr.aria-describedby]="'confirm-' + s.id"
                      (click)="accept(s)"
                    >
                      Merge
                    </button>
                    <button type="button" (click)="cancel(s)">Cancel</button>
                  </div>
                } @else {
                  <div class="acts">
                    <button
                      type="button"
                      [id]="'accept-' + s.id"
                      [attr.aria-label]="'Accept: ' + w.subject"
                      [attr.aria-describedby]="'say-' + s.id"
                      (click)="s.act === 'merge' ? confirm(s) : accept(s)"
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      class="quiet"
                      [attr.aria-label]="'Dismiss: ' + w.subject"
                      [attr.aria-describedby]="'say-' + s.id"
                      (click)="dismiss(s)"
                    >
                      Dismiss
                    </button>
                  </div>
                }
              </li>
            }
          </ul>
        }
        <p class="said" role="status" id="suggestions-said" tabindex="-1">{{ said() }}</p>
      </section>
    }
  `,
  styles: `
    .suggestions {
      margin-top: var(--space-3);
    }
    h3 {
      margin: 0 0 var(--space-1);
      font-size: 15px;
      color: var(--quiet);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      border-top: 1px solid var(--rule);
    }
    li {
      display: flex;
      flex-wrap: wrap;
      gap: 4px var(--space-2);
      align-items: center;
      justify-content: space-between;
      padding: 6px 4px;
      border-bottom: 1px solid var(--rule);
    }
    .what {
      flex: 1 1 14rem;
      margin: 0;
      overflow-wrap: anywhere;
    }
    .why {
      display: block;
      color: var(--quiet);
      font-size: 14px;
    }
    .acts {
      display: flex;
      gap: var(--space-3);
      align-items: center;
    }
    .acts button:not(.quiet) {
      min-height: 36px;
    }
    .said {
      margin: var(--space-1) 0 0;
      color: var(--quiet);
      font-size: 14px;
    }
    .said:empty {
      margin: 0;
    }
  `,
})
export class KitchenSuggestions {
  protected readonly suggestions = inject(KitchenSuggestionsService);
  private readonly ingredients = inject(IngredientsService);
  private readonly notes = inject(NotesService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  protected readonly said = signal('');
  /** The merge waiting on its confirmation, by suggestion id. */
  protected readonly confirming = signal<string | undefined>(undefined);
  private refocus?: ReturnType<typeof setTimeout>;
  private known = new Set<string>();

  constructor() {
    // What the last answer did is said until a suggestion arrives that
    // was not there: under a new row it would read as being about it
    // (UI review of #410, 2026-12-14).
    effect(() => {
      const ids = this.suggestions.shown().map((s) => s.id);
      const fresh = ids.some((id) => !this.known.has(id));
      this.known = new Set(ids);
      if (fresh) untracked(() => this.said.set(''));
    });
  }

  /** An ingredient's first name, by id. */
  protected nameOf(id: string): string {
    return this.ingredients.find(id)?.names[0] ?? '';
  }

  /** A suggestion in plain words. */
  protected words(s: ShownSuggestion): Said {
    const subject =
      s.about === 'line' ? plainText(s.item ?? '') || (s.item ?? '') : this.nameOf(s.subject ?? '');
    const title = s.recipe ? this.recipeTitle(s.recipe) : undefined;
    const inRecipe = title ? ` in ${title}` : '';
    const under = (section?: string) =>
      section ? (s.newSection ? `, under a new section, ${section}` : `, under ${section}`) : '';
    const why = s.why;
    switch (s.act) {
      case 'merge':
        return { subject, rest: ` is the same as your ${this.nameOf(s.keep)}.` };
      case 'also':
        // Says what Accept keeps, which can differ from the line shown
        // (UI review of #410, 2026-12-14).
        return {
          subject,
          rest: `${inRecipe} is your ${this.nameOf(s.ingredient)}: "${s.name}" becomes another name for it.`,
        };
      case 'add':
        return {
          subject,
          rest: `${inRecipe} could be a new ingredient, ${s.names[0]}${under(s.section)}.`,
          why,
        };
      case 'rename': {
        const parts: string[] = [];
        if (s.names) parts.push(`could be called ${s.names[0]}, the old name kept as another`);
        if (s.section) {
          parts.push(
            s.newSection
              ? `could go under a new section, ${s.section}`
              : `could go under ${s.section}`,
          );
        }
        return { subject, rest: ` ${parts.join('; it ')}.`, why };
      }
    }
  }

  /** A recipe's title, when this device can read it. */
  private recipeTitle(id: string): string | undefined {
    const note = this.notes.find(id);
    return note && !note.locked && note.title.trim() ? note.title.trim() : undefined;
  }

  protected confirm(s: ShownSuggestion): void {
    this.confirming.set(s.id);
    this.said.set('');
    this.focus(`merge-${s.id}`, s.id, false);
  }

  protected cancel(s: ShownSuggestion): void {
    this.confirming.set(undefined);
    this.focus(`accept-${s.id}`, s.id, false);
  }

  protected accept(s: ShownSuggestion): void {
    const w = this.words(s);
    const next = this.nextOf(s);
    const refused = this.suggestions.accept(s);
    this.confirming.set(undefined);
    if (refused) {
      this.said.set(refused);
      return;
    }
    this.said.set(this.done(s, w.subject));
    this.focus(next ? `accept-${next}` : 'suggestions-said', s.id, true);
  }

  protected dismiss(s: ShownSuggestion): void {
    const w = this.words(s);
    const next = this.nextOf(s);
    const refused = this.suggestions.dismiss(s);
    if (refused) {
      this.said.set(refused);
      return;
    }
    this.said.set(`Dismissed the suggestion for ${w.subject}.`);
    this.focus(next ? `accept-${next}` : 'suggestions-said', s.id, true);
  }

  /** What an Accept did, in words. */
  private done(s: ShownSuggestion, subject: string): string {
    switch (s.act) {
      case 'merge':
        return `Merged ${subject} into ${this.nameOf(s.keep)}.`;
      case 'also':
        return `${s.name} is now another name of ${this.nameOf(s.ingredient)}.`;
      case 'add':
        return `Added ${s.names[0]}${s.section ? ` under ${s.section}` : ''}.`;
      case 'rename':
        return s.names
          ? `${subject} is now called ${s.names[0]}${s.section ? `, under ${s.section}` : ''}.`
          : `${subject} is now under ${s.section}.`;
    }
  }

  /** The suggestion after `s`, else the one before: where focus goes once `s` is answered. */
  private nextOf(s: ShownSuggestion): string | undefined {
    const all = this.suggestions.shown();
    const at = all.findIndex((x) => x.id === s.id);
    return (all[at + 1] ?? all[at - 1])?.id;
  }

  /**
   * Focus to element `id` once drawn; when `gone`, only once suggestion
   * `of` has left the list (the cache answers in its own time), looked
   * for again for up to a second, then the status line.
   */
  private focus(id: string, of: string, gone: boolean): void {
    const find = (x: string) =>
      [...this.host.nativeElement.querySelectorAll<HTMLElement>('[id]')].find((e) => e.id === x);
    clearTimeout(this.refocus);
    const attempt = (tries: number) => {
      const left = !gone || !find(`say-${of}`);
      const el = find(id);
      if (left && el) return el.focus();
      if (tries > 0) {
        this.refocus = setTimeout(() => attempt(tries - 1), 50);
        return;
      }
      find('suggestions-said')?.focus();
    };
    afterNextRender(() => attempt(20), { injector: this.injector });
  }
}
