import {
  DestroyRef,
  Injectable,
  InjectionToken,
  Injector,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { autoId, paths } from '@mossgoblin/schema';
import { httpsCallable } from 'firebase/functions';
import { AuthService } from '../auth.service';
import { DB, type Data, type Query } from '../data/db';
import { FIREBASE } from '../firebase';
import { callableMessage } from '../platform/callable-message';
import { LocalStore } from '../platform/local-store';
import { NOW, RANDOM_BYTES } from '../platform/platform';

/** Links saved before the account was known, kept on the device. */
export const PENDING_LINKS_KEY = 'goblin.pendingLinks';

/** The most writes one batch takes, well under Firestore's 500. */
const BATCH = 400;

/** A week: what has waited this long unread is mentioned in Right Now. */
export const WAITED_MS = 7 * 24 * 60 * 60 * 1000;

/** Something saved to read later (#48), as the app shows it. */
export interface ReadingItem {
  id: string;
  kind: string;
  name: string;
  url?: string;
  noteId?: string;
  read: boolean;
  /** Milliseconds; undefined while a new one's time is pending. */
  savedAt?: number;
  pages?: number;
  importError?: string;
  /** Whether the server has kept the page's text (`textPath`). */
  hasText?: boolean;
  /** The page's article (2026-12-25), as an article of the Reader has them. */
  readerState?: 'requested' | 'working' | 'done' | 'failed';
  readerContent?: string;
  readerError?: string;
  /** Milliseconds. */
  updatedAt?: number;
}

/** The callable the service calls; its reads and writes are `DB`'s. */
export interface ReadingApi {
  /** fetchSavedArticle (2026-12-25): a saved link's article, kept on its record. */
  fetchSavedArticle(attachmentId: string): Promise<void>;
}

export const READING_API = new InjectionToken<ReadingApi>('reading-api', {
  providedIn: 'root',
  factory: () => {
    // Firebase is taken when a fetch is asked for: most screens that
    // know the queue only count it.
    const injector = inject(Injector);
    return {
      fetchSavedArticle: async (attachmentId) => {
        const { functions } = injector.get(FIREBASE);
        await httpsCallable(functions, 'fetchSavedArticle')({ attachmentId });
      },
    };
  },
});

/** What the queue lists: what was saved to read. */
export const READING_QUERY: Query = { where: [['toRead', '==', true]] };

const READER_STATES = ['requested', 'working', 'done', 'failed'];

const millis = (v: unknown) => (v as { toMillis?: () => number } | undefined)?.toMillis?.();

function toItem(id: string, d: Record<string, unknown>): ReadingItem {
  const at = millis(d['createdAt']);
  const changed = millis(d['updatedAt']);
  return {
    id,
    kind: String(d['kind'] ?? 'link'),
    name: String(d['name'] ?? ''),
    ...(typeof d['url'] === 'string' ? { url: d['url'] } : {}),
    ...(typeof d['noteId'] === 'string' ? { noteId: d['noteId'] } : {}),
    read: d['read'] === true,
    ...(at === undefined ? {} : { savedAt: at }),
    ...(typeof d['pages'] === 'number' ? { pages: d['pages'] } : {}),
    ...(typeof d['importError'] === 'string' ? { importError: d['importError'] } : {}),
    ...(typeof d['textPath'] === 'string' ? { hasText: true } : {}),
    ...(READER_STATES.includes(String(d['readerState']))
      ? { readerState: d['readerState'] as ReadingItem['readerState'] }
      : {}),
    ...(typeof d['readerContent'] === 'string' ? { readerContent: d['readerContent'] } : {}),
    ...(typeof d['readerError'] === 'string' ? { readerError: d['readerError'] } : {}),
    ...(changed === undefined ? {} : { updatedAt: changed }),
  };
}

/** Whether `text` is a link that can be saved: http or https. */
export function linkOf(text: string): URL | undefined {
  try {
    const url = new URL(text.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The day something was saved, for its line: "Dec 25". */
export function savedOn(item: ReadingItem): string {
  return item.savedAt
    ? new Date(item.savedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : 'just now';
}

/**
 * The reading queue (#48): PDFs and links saved to read later, newest
 * first. Saving a link writes its record at once, offline too; a
 * function fetches its title and text when it reaches the server.
 */
@Injectable({ providedIn: 'root' })
export class ReadingService {
  private readonly auth = inject(AuthService);
  private readonly db = inject(DB);
  private readonly api = inject(READING_API);
  private readonly now = inject(NOW);
  private readonly random = inject(RANDOM_BYTES);
  private readonly store = inject(LocalStore);

  private readonly items = signal<ReadingItem[]>([]);
  /** Newest first. */
  readonly queue = computed(() =>
    [...this.items()].sort((a, b) => (b.savedAt ?? Infinity) - (a.savedAt ?? Infinity)),
  );
  readonly unread = computed(() => this.queue().filter((i) => !i.read));
  /** Read already: folded away under the queue, until cleared (2026-12-26). */
  readonly done = computed(() => this.queue().filter((i) => i.read));
  /** Whether that fold is open: kept while the app is, so an article opened from it comes back to it. */
  readonly doneOpen = signal(false);
  /** Unread things saved a week ago or more, for Right Now. */
  readonly waited = computed(() =>
    this.unread().filter((i) => i.savedAt !== undefined && this.now() - i.savedAt >= WAITED_MS),
  );

  /** Whether the queue has been read once, so one not in it is not here. */
  readonly loaded = computed(() => this.heard());
  private readonly heard = signal(false);

  /** Ones saved again before the queue was first read, for `requeue` then. */
  private readonly savedAgain = new Set<string>();

  private uid?: string;
  private stop?: () => void;

  constructor() {
    effect(() => {
      const uid = this.auth.user()?.uid;
      if (uid === this.uid) return;
      this.stop?.();
      this.stop = undefined;
      this.uid = uid;
      this.items.set([]);
      this.heard.set(false);
      this.savedAgain.clear();
      if (!uid) return;
      for (const { id, url } of this.waiting()) this.write(uid, id, url);
      this.store.remove(PENDING_LINKS_KEY);
      this.stop = this.db.listenDocs(
        paths.attachments(uid),
        READING_QUERY,
        { estimate: true },
        (docs) => {
          this.items.set(docs.map((d) => toItem(d.id, d.data)));
          this.heard.set(true);
          const again = [...this.savedAgain];
          this.savedAgain.clear();
          for (const id of again) this.requeue(id);
        },
        (err) => console.error('reading queue listener', err),
      );
    });
    inject(DestroyRef).onDestroy(() => this.stop?.());
  }

  /**
   * Saves a link to read later; returns its id, or undefined if it is no
   * link. While the account is still restoring, it waits here and is
   * written the moment it is known.
   */
  save(text: string): string | undefined {
    const url = linkOf(text);
    if (!url) return undefined;
    const id = autoId(this.random);
    const uid = this.auth.user()?.uid;
    if (uid) this.write(uid, id, url.toString());
    // Kept on the device, so a reload before sign-in loses nothing (review on #100).
    else this.store.set(PENDING_LINKS_KEY, [...this.waiting(), { id, url: url.toString() }]);
    return id;
  }

  /** Links saved before the account was known. */
  private waiting(): { id: string; url: string }[] {
    return this.store.get<{ id: string; url: string }[]>(PENDING_LINKS_KEY) ?? [];
  }

  private write(uid: string, id: string, url: string): void {
    const now = this.db.serverTime();
    void this.db
      .set(`${paths.attachments(uid)}/${id}`, {
        kind: 'link',
        name: url,
        url,
        toRead: true,
        read: false,
        createdAt: now,
        updatedAt: now,
        createdBy: 'user',
      })
      .catch((err) => console.error('link not saved', err));
  }

  /** One in the queue, read or not. */
  find(id: string): ReadingItem | undefined {
    return this.items().find((i) => i.id === id);
  }

  /**
   * Asks the server for a saved link's article (2026-12-25), kept on
   * its record; the listener shows it when it lands. Needs the network;
   * the message says why not, otherwise undefined.
   */
  async fetchArticle(id: string): Promise<string | undefined> {
    if (!this.auth.user()?.uid) return 'Sign in first.';
    try {
      await this.api.fetchSavedArticle(id);
      return undefined;
    } catch (err) {
      const message = callableMessage(err);
      // Another device asked first: its answer lands on the record.
      if (/Already fetching/.test(message)) return undefined;
      return /Could not fetch|used up/.test(message)
        ? message
        : 'Could not fetch the page. Are you online?';
    }
  }

  /**
   * Takes everything read off the queue (Eric, 2026-12-26); returns the
   * ids, for `putBack`. Only `toRead` goes: the record, its text and
   * its file stay, so search still finds them.
   */
  clearRead(): string[] {
    const ids = this.done().map((i) => i.id);
    this.setMany(ids, { toRead: false });
    return ids;
  }

  /** Puts cleared ones back, read as they were. */
  putBack(ids: readonly string[]): void {
    this.setMany(ids, { toRead: true });
  }

  /** Puts one saved again back to read, if it was cleared; one still in the queue is left as it is. */
  requeue(id: string): void {
    // Until the queue is first read, nothing says whether it was cleared: it waits.
    if (!this.heard()) this.savedAgain.add(id);
    else if (!this.find(id)) this.setMany([id], { toRead: true, read: false });
  }

  private setMany(ids: readonly string[], fields: Data): void {
    const uid = this.auth.user()?.uid;
    if (!uid) return;
    for (let at = 0; at < ids.length; at += BATCH) {
      void this.db
        .commit(
          ids.slice(at, at + BATCH).map((id) => ({
            path: `${paths.attachments(uid)}/${id}`,
            data: { ...fields, updatedAt: this.db.serverTime() },
            merge: true,
          })),
        )
        .catch((err) => console.error('reading queue not saved', err));
    }
  }

  /** Marks one read, or unread again. */
  setRead(id: string, read: boolean): void {
    const uid = this.auth.user()?.uid;
    if (!uid) return;
    void this.db
      .set(
        `${paths.attachments(uid)}/${id}`,
        { read, updatedAt: this.db.serverTime() },
        { merge: true },
      )
      .catch((err) => console.error('reading mark not saved', err));
  }
}
