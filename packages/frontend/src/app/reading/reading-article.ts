import {
  Component,
  DestroyRef,
  HostListener,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { AttachmentsService } from '../attachments/attachments.service';
import { HomeLink } from '../home/home-link';
import { Icon } from '../home/icon';
import { NOW, ONLINE } from '../platform/platform';
import { ArticleBody, articleHtmlOf } from '../reader/article-body';
import { ReaderService } from '../reader/reader.service';
import { ItemsAtHand } from '../reader/items-at-hand';
import { OWNS_KEYS, composing, editable } from '../shortcuts/shortcuts';
import { openPdf } from './open-pdf';
import { ReadingService, linkOf, savedOn } from './reading.service';

/** Waited this long, a page is not coming by itself; the server's claims go stale as fast. */
export const FETCH_STALE_MS = 2 * 60_000;

/** The least text a feed gave that stands in for the page's: what the server calls an article. */
const REAL_TEXT = 80;

/** What the page's text is waiting on, and since when if the record says. */
interface Wait {
  /** `import`: the server's own first look; `ask`: this screen's to ask for; `claim`: asked. */
  for: 'import' | 'ask' | 'claim';
  id: string;
  since?: number;
}

/**
 * A link from the reading queue, read here (Eric, 2026-12-25): the
 * page's article as the Reader shows one, its page an icon away. The
 * server keeps the article as it imports the link; one saved before
 * that is asked for as it is opened, once. Opening marks nothing read:
 * the queue is marked by hand, and Right Now counts on it.
 */
@Component({
  selector: 'app-reading-article',
  imports: [ArticleBody, HomeLink, Icon, RouterLink],
  template: `
    <main class="page">
      <header class="top">
        <app-home-link />
        <a routerLink="/reading" class="back"
          ><app-icon name="chevron-left" [size]="18" /><span class="name">Reading queue</span></a
        >
        @if (item(); as it) {
          <span class="actions">
            <button
              type="button"
              class="icon"
              [attr.aria-label]="it.read ? 'Mark unread' : 'Mark read'"
              [attr.title]="it.read ? 'Mark unread' : 'Mark read'"
              (click)="reading.setRead(it.id, !it.read)"
            >
              <app-icon [name]="it.read ? 'unread' : 'check'" [size]="22" />
            </button>
            <!-- A PDF is no page: its own button opens it. -->
            @if (state() !== 'file' && page(); as url) {
              <a
                class="icon"
                [href]="url.href"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open the page"
                title="Open the page, in a new tab"
              >
                <app-icon name="open-page" [size]="22" />
              </a>
            }
          </span>
        }
      </header>
      @if (item(); as it) {
        <article>
          <header>
            <h1>{{ it.name }}</h1>
            <p class="meta">
              @if (page(); as url) {
                {{ url.hostname }} ·
              }
              saved {{ savedOn(it) }}
            </p>
          </header>
          @switch (state()) {
            @case ('file') {
              <p>{{ page() ? 'This link is a PDF, not a page.' : 'This is a PDF.' }}</p>
              <p class="acts">
                @if (it.noteId) {
                  <a [routerLink]="['/n', it.noteId]">Open its note</a>
                } @else {
                  <button type="button" (click)="open(it.id)">Open the PDF</button>
                }
              </p>
              @if (fileSaid()) {
                <p class="status" role="status">{{ fileSaid() }}</p>
              }
            }
            @case ('fetching') {
              <p class="status" role="status">Fetching the page…</p>
            }
            @case ('offline') {
              <p class="status" role="status">
                You are offline. The page’s text arrives once you are online.
              </p>
            }
            @case ('failed') {
              <p class="status" role="status">{{ why() }}</p>
              <p class="acts">
                @if (page(); as url) {
                  <a [href]="url.href" target="_blank" rel="noopener noreferrer">Open the page</a>
                }
                <button type="button" (click)="fetch(it.id)">Try again</button>
              </p>
              @if (kept()) {
                <p class="meta">This is the text the Reader has of it.</p>
              }
            }
          }
          @if (text() !== undefined) {
            <div appArticleBody [html]="html()"></div>
          }
        </article>
      } @else if (reading.loaded()) {
        <p class="muted">This article is not on this device. Open it online, or go back.</p>
      }
    </main>
  `,
  styles: `
    /* As the Reader's article (reader-article.ts). */
    .top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 2px;
    }
    .back {
      flex: 1 1 0;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      min-height: 44px;
      min-width: 64px;
      margin-left: var(--space-2);
      padding: 0 8px;
      color: var(--quiet);
      text-decoration: none;
      white-space: nowrap;
    }
    .back .name {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .actions {
      display: flex;
      gap: 2px;
      margin-left: auto;
    }
    .icon {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 44px;
      height: 44px;
      padding: 0;
      border: 0;
      border-radius: var(--radius-control);
      background: transparent;
      cursor: pointer;
    }
    h1 {
      margin: var(--space-2) 0 var(--space-1);
      font-size: 25px;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    .meta,
    .muted,
    .status {
      color: var(--quiet);
      font-size: 14px;
    }
    .acts {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-3);
    }
    .acts :is(a, button) {
      display: inline-flex;
      align-items: center;
      min-height: 44px;
    }
  `,
})
export class ReadingArticle {
  protected readonly reading = inject(ReadingService);
  private readonly attachments = inject(AttachmentsService);
  private readonly atHand = inject(ItemsAtHand);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  private readonly now = inject(NOW);
  private readonly isOnline = inject(ONLINE);
  private readonly id = toSignal(
    inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')),
    { initialValue: '' },
  );
  protected readonly savedOn = savedOn;

  protected readonly item = computed(() => this.reading.find(this.id()));
  /** The link's page, when it is one to open. */
  protected readonly page = computed(() => linkOf(this.item()?.url ?? ''));
  private readonly online = signal(this.isOnline());
  /** The record whose article is being asked for from here. */
  private readonly fetching = signal<string | undefined>(undefined);
  /** What the server or the network said to that, for the record asked for. */
  private readonly refused = signal<{ id: string; why: string } | undefined>(undefined);
  protected readonly fileSaid = signal('');

  /** The page's own article, once it is here. */
  private readonly article = computed(() => {
    const it = this.item();
    return it?.kind === 'link' && it.readerState === 'done'
      ? it.readerContent || undefined
      : undefined;
  });

  /** What the article waits on, the same value while it is the same wait. */
  private readonly wait = computed<Wait | undefined>(
    () => {
      const it = this.item();
      if (!it || it.kind !== 'link' || this.article() !== undefined) return undefined;
      if (it.readerState === 'working' || it.readerState === 'requested')
        return { for: 'claim', id: it.id, since: it.updatedAt };
      if (it.readerState || it.importError) return undefined;
      return it.hasText
        ? { for: 'ask', id: it.id }
        : { for: 'import', id: it.id, since: it.savedAt };
    },
    { equal: (a, b) => a?.for === b?.for && a?.id === b?.id && a?.since === b?.since },
  );
  /** That wait has gone on too long: no more "Fetching" (a lost fetch never ends). */
  private readonly late = signal(false);

  protected readonly state = computed(() => {
    const it = this.item();
    if (!it) return undefined;
    if (it.kind !== 'link') return 'file';
    if (this.article() !== undefined) return 'text';
    if (this.fetching() === it.id) return 'fetching';
    if (this.refused()?.id === it.id || !this.wait()) return 'failed';
    if (!this.online()) return 'offline';
    return this.late() ? 'failed' : 'fetching';
  });

  /** Why there is no article, in words. */
  protected readonly why = computed(() => {
    const it = this.item();
    const refused = this.refused();
    if (refused && refused.id === it?.id) return refused.why;
    if (this.wait()) return 'Could not fetch the page: it is taking too long.';
    const why = it?.readerError ?? it?.importError ?? 'no reason was given';
    return `Could not fetch the page: ${why}`;
  });

  /** For a page that could not be read, what the Reader has of it, if it is at hand. */
  protected readonly kept = computed(() => {
    if (this.state() !== 'failed') return undefined;
    const item = this.atHand.savedAs(this.id());
    const text = (item?.readerContent || item?.content || '').trim();
    return text.length >= REAL_TEXT ? text : undefined;
  });
  protected readonly text = computed(() => this.article() ?? this.kept());
  protected readonly html = articleHtmlOf(this.text);

  constructor() {
    // The images setting, with the Reader and Podcasts both off too.
    inject(ReaderService).wantSettings();
    const view = this.doc.defaultView;
    const update = () => this.online.set(this.isOnline());
    view?.addEventListener('online', update);
    view?.addEventListener('offline', update);
    inject(DestroyRef).onDestroy(() => {
      view?.removeEventListener('online', update);
      view?.removeEventListener('offline', update);
    });
    // The wait's end, from the record's own time or from now, whichever
    // came first, so a device whose clock is behind does not wait longer.
    effect((onCleanup) => {
      const wait = this.wait();
      const now = this.now();
      const left = Math.min(wait?.since ?? now, now) + FETCH_STALE_MS - now;
      this.late.set(!!wait && left <= 0);
      if (!wait || left <= 0) return;
      const timer = setTimeout(() => this.late.set(true), left);
      onCleanup(() => clearTimeout(timer));
    });
    // A link imported before articles were kept is asked for as it is
    // opened, once: a refusal waits for Try again, never a loop.
    const asked = new Set<string>();
    effect(() => {
      const wait = this.wait();
      if (wait?.for !== 'ask' || !this.online() || asked.has(wait.id)) return;
      asked.add(wait.id);
      untracked(() => void this.fetch(wait.id));
    });
  }

  protected async fetch(id: string): Promise<void> {
    this.fetching.set(id);
    this.refused.set(undefined);
    try {
      const why = await this.reading.fetchArticle(id);
      if (why) this.refused.set({ id, why });
    } finally {
      this.fetching.update((f) => (f === id ? undefined : f));
    }
  }

  /** A link that became a PDF: its file, as the queue opens it. */
  protected async open(id: string): Promise<void> {
    this.fileSaid.set((await openPdf(this.attachments, id)) ?? '');
  }

  /** The Reader's own keys, those with something to do here: v, m and Escape. */
  @HostListener('document:keydown', ['$event'])
  protected keys(event: KeyboardEvent): void {
    if (event.defaultPrevented || composing(event) || editable(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (this.doc.querySelector(OWNS_KEYS)) return;
    const it = this.item();
    const page = this.page();
    switch (event.key) {
      case 'm':
        if (it) this.reading.setRead(it.id, !it.read);
        break;
      case 'v':
        if (page) window.open(page.href, '_blank', 'noopener');
        break;
      case 'Escape':
        void this.router.navigate(['/reading']);
        break;
      default:
        return;
    }
    event.preventDefault();
  }
}
