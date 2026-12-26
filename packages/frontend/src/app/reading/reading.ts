import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AttachmentsService } from '../attachments/attachments.service';
import { openPdf } from './open-pdf';
import { type ReadingItem, ReadingService, savedOn } from './reading.service';
import { PageHeader } from '../home/page-header';

/** How long Clear read offers Undo. */
export const UNDO_MS = 8_000;

/**
 * The reading queue (#48): PDFs and links saved to read later, newest
 * first; what is read folds away under them, to clear with Undo (Eric,
 * 2026-12-26). A link can be saved here; its title and
 * text arrive once a function has fetched it. A link opens here in the
 * app, as an article (`ReadingArticle`, Eric, 2026-12-25); a PDF opens
 * its note or its file.
 */
@Component({
  selector: 'app-reading',
  imports: [NgTemplateOutlet, PageHeader, RouterLink],
  template: `
    <main class="page">
      <app-page-header title="Reading queue" />
      <form novalidate (submit)="save($event, link)">
        <label>
          <span class="visually-hidden">Link to save</span>
          <input #link type="url" placeholder="Paste a link to read later" enterkeyhint="done" />
        </label>
        <button type="submit">Save</button>
      </form>
      @if (status()) {
        <p class="status" role="status">{{ status() }}</p>
      }
      <div #lists class="lists" tabindex="-1">
        @if (reading.unread().length === 0) {
          <p class="muted">
            {{
              reading.queue().length
                ? 'Everything here is read.'
                : 'Nothing saved to read. Save a link, or ask Claude to save a paper.'
            }}
          </p>
        }
        <ul id="reading-unread" aria-label="Reading queue">
          @for (item of reading.unread(); track item.id) {
            <li>
              <ng-container
                [ngTemplateOutlet]="row"
                [ngTemplateOutletContext]="{ $implicit: item }"
              />
            </li>
          }
        </ul>
        @if (reading.done().length; as n) {
          <!-- Read, folded as the shopping list's Bought is (2026-12-26). -->
          <div class="foot">
            <h2 class="fold-head">
              <button
                type="button"
                class="fold"
                id="reading-fold"
                aria-controls="reading-done"
                [attr.aria-expanded]="reading.doneOpen()"
                (click)="reading.doneOpen.set(!reading.doneOpen())"
              >
                <span class="fold-text">Read ({{ n }})</span>
                <span class="chevron" aria-hidden="true"></span>
              </button>
            </h2>
            @if (reading.doneOpen()) {
              <button type="button" class="clear" (click)="clear()">Clear read</button>
            }
          </div>
          <div id="reading-done" [hidden]="!reading.doneOpen()">
            <ul aria-label="Read">
              @for (item of reading.done(); track item.id) {
                <li class="read">
                  <ng-container
                    [ngTemplateOutlet]="row"
                    [ngTemplateOutletContext]="{ $implicit: item }"
                  />
                </li>
              }
            </ul>
          </div>
        }
        @if (cleared(); as ids) {
          <p class="cleared" role="status">
            Cleared {{ ids.length }} from the queue.
            <button type="button" id="reading-undo" (click)="undo()">Undo</button>
          </p>
        }
      </div>
      <ng-template #row let-item>
        @if (item.url && item.kind === 'link') {
          <a class="name" [routerLink]="['/reading', item.id]">{{ item.name }}</a>
        } @else if (item.noteId) {
          <a class="name" [routerLink]="['/n', item.noteId]">{{ item.name }}</a>
        } @else {
          <button type="button" class="name link" (click)="open(item)">{{ item.name }}</button>
        }
        <span class="meta">{{ meta(item) }}</span>
        @if (item.importError) {
          <span class="meta">Could not fetch: {{ item.importError }}</span>
        }
        <button
          type="button"
          class="mark"
          [id]="'mark-' + item.id"
          [attr.aria-label]="(item.read ? 'Mark unread: ' : 'Mark read: ') + item.name"
          (click)="mark(item)"
        >
          {{ item.read ? 'Mark unread' : 'Mark read' }}
        </button>
      </ng-template>
    </main>
  `,
  styles: `
    form {
      display: flex;
      gap: var(--space-2);
      margin-bottom: var(--space-3);
    }
    label {
      flex: 1;
    }
    input {
      box-sizing: border-box;
      width: 100%;
      font: inherit;
      padding: 10px 12px;
      border: var(--border) solid var(--rule);
      border-radius: var(--radius-control);
      color: var(--ink);
      background: var(--surface);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    li {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 2px var(--space-2);
      padding: 10px 4px;
      border-bottom: 1px solid var(--rule);
    }
    li.read .name {
      color: var(--quiet);
    }
    .name {
      font-weight: 600;
      color: var(--ink);
      overflow-wrap: anywhere;
    }
    .link {
      font: inherit;
      font-weight: 600;
      text-align: left;
      background: none;
      border: 0;
      padding: 0;
      cursor: pointer;
      text-decoration: underline;
    }
    .meta,
    .muted,
    .status {
      grid-column: 1;
      color: var(--quiet);
      font-size: 14px;
    }
    .lists:focus {
      outline: none;
    }
    /* The fold, as the shopping list's Bought (computed-list.ts). */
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
    .clear,
    .cleared button {
      flex: none;
      min-height: 44px;
    }
    .cleared {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      margin-top: var(--space-3);
    }
    .mark {
      grid-column: 2;
      grid-row: 1 / span 2;
      align-self: center;
    }
  `,
})
export class Reading {
  protected readonly reading = inject(ReadingService);
  private readonly attachments = inject(AttachmentsService);
  protected readonly status = signal('');
  /** What Clear read took off, while Undo is offered. */
  protected readonly cleared = signal<string[] | undefined>(undefined);
  private readonly lists = viewChild.required<ElementRef<HTMLElement>>('lists');
  private undoTimer?: ReturnType<typeof setTimeout>;
  private refocus?: ReturnType<typeof setTimeout>;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.undoTimer);
      clearTimeout(this.refocus);
    });
  }

  /**
   * Read, or unread again: the row goes to the other list, so the focus
   * goes on to the next one in this list, or, when it was the last, to
   * the fold, or to the row where it now is.
   */
  protected mark(item: ReadingItem): void {
    const from = item.read ? this.reading.done() : this.reading.unread();
    const at = from.findIndex((i) => i.id === item.id);
    const next = from[at + 1] ?? from[at - 1];
    this.reading.setRead(item.id, !item.read);
    if (next) this.focus(`#${CSS.escape(`mark-${next.id}`)}`);
    else if (item.read) this.focus(`#reading-unread #${CSS.escape(`mark-${item.id}`)}`);
    else this.focus('#reading-fold');
  }

  /** Clear read: off the queue, kept for search, with Undo for a few seconds. */
  protected clear(): void {
    const ids = this.reading.clearRead();
    if (!ids.length) return;
    this.status.set('');
    this.cleared.set(ids);
    this.reading.doneOpen.set(false);
    this.focus('#reading-undo');
    clearTimeout(this.undoTimer);
    this.undoTimer = setTimeout(() => {
      // Undo goes; its focus stays in the lists rather than nowhere.
      if (document.activeElement?.id === 'reading-undo') this.lists().nativeElement.focus();
      this.cleared.set(undefined);
    }, UNDO_MS);
  }

  protected undo(): void {
    clearTimeout(this.undoTimer);
    this.reading.putBack(this.cleared() ?? []);
    this.reading.doneOpen.set(true);
    this.cleared.set(undefined);
    this.focus('#reading-fold');
  }

  /**
   * Focuses what `selector` finds in the lists, looked for again for up
   * to a second: a row or the fold is drawn once the cache's snapshot
   * has the change, a moment after the act.
   */
  private focus(selector: string, tries = 20): void {
    clearTimeout(this.refocus);
    this.refocus = setTimeout(() => {
      const el = this.lists().nativeElement.querySelector<HTMLElement>(selector);
      if (el) el.focus({ preventScroll: true });
      else if (tries > 0) this.focus(selector, tries - 1);
    }, 50);
  }

  protected save(event: Event, input: HTMLInputElement): void {
    event.preventDefault();
    if (this.reading.save(input.value)) {
      input.value = '';
      this.status.set('Saved. Its title and text arrive in a moment.');
    } else {
      this.status.set('That is not a link. Paste one starting with https://.');
    }
  }

  /** A PDF with no note: its file, from the device or a download. */
  protected async open(item: ReadingItem): Promise<void> {
    const why = await openPdf(this.attachments, item.id);
    if (why) this.status.set(why);
  }

  protected meta(item: ReadingItem): string {
    const kind = item.kind === 'pdf' ? `PDF${item.pages ? `, ${item.pages} pages` : ''}` : 'Link';
    return `${kind} · saved ${savedOn(item)}`;
  }
}
