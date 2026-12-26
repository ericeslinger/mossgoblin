import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { User } from 'firebase/auth';
import { AuthService } from '../auth.service';
import { NOW, RANDOM_BYTES } from '../platform/platform';
import { FakeDb, isServerTime, provideFakeDb } from '../testing/fake-db';
import {
  PENDING_LINKS_KEY,
  READING_API,
  READING_QUERY,
  ReadingService,
  WAITED_MS,
  linkOf,
} from './reading.service';

const NOW_MS = Date.parse('2026-10-08T12:00:00Z');
const stamp = (ms: number) => ({ toMillis: () => ms });
const QUEUE = 'users/u1/attachments';

function setup({ held = false } = {}) {
  localStorage.clear();
  const db = new FakeDb({ now: () => NOW_MS, ...(held ? { held } : {}) });
  const api = { fetchSavedArticle: vi.fn(async (_id: string) => undefined) };
  const user = signal<User | null | undefined>({ uid: 'u1' } as User);
  TestBed.configureTestingModule({
    providers: [
      ...provideFakeDb(db),
      { provide: AuthService, useValue: { user } },
      { provide: READING_API, useValue: api },
      { provide: NOW, useValue: () => NOW_MS },
      { provide: RANDOM_BYTES, useValue: (b: Uint8Array) => b.fill(7) },
    ],
  });
  const reading = TestBed.inject(ReadingService);
  TestBed.tick();
  return { reading, db, user, api };
}

describe('ReadingService', () => {
  it('lists what is saved to read, newest first, and what has waited a week', () => {
    const { reading, db } = setup();
    // A pending time reads as an estimate, not null.
    expect(db.listeners()).toEqual([
      {
        path: QUEUE,
        query: READING_QUERY,
        opts: { estimate: true },
        stopped: false,
        failed: false,
      },
    ]);
    expect(READING_QUERY).toEqual({ where: [['toRead', '==', true]] });
    db.load(QUEUE, [
      {
        id: 'old',
        data: {
          kind: 'pdf',
          name: 'Old paper',
          toRead: true,
          read: false,
          pages: 9,
          createdAt: stamp(NOW_MS - WAITED_MS - 1),
        },
      },
      {
        id: 'new',
        data: {
          kind: 'link',
          name: 'Fresh',
          url: 'https://x.test',
          toRead: true,
          read: false,
          createdAt: stamp(NOW_MS - 1000),
        },
      },
      {
        id: 'done',
        data: {
          kind: 'link',
          name: 'Done',
          toRead: true,
          read: true,
          createdAt: stamp(NOW_MS - 2 * WAITED_MS),
        },
      },
      { id: 'pending', data: { kind: 'link', name: 'Just saved', toRead: true, read: false } },
      // Not in the queue: saved as a note's attachment.
      { id: 'attached', data: { kind: 'pdf', name: 'Filed', toRead: false, read: false } },
    ]);
    expect(reading.queue().map((i) => i.id)).toEqual(['pending', 'new', 'old', 'done']);
    expect(reading.unread().map((i) => i.id)).toEqual(['pending', 'new', 'old']);
    expect(reading.waited().map((i) => i.id)).toEqual(['old']);
    expect(reading.queue()[2]).toMatchObject({ kind: 'pdf', pages: 9 });
  });

  it('saves a link at once, as the gardener’s, and marks things read', () => {
    const { reading, db } = setup();
    db.offline();
    const id = reading.save('  https://example.com/seeds  ');
    expect(id).toBeDefined();
    const [path, data, opts] = db.set.mock.lastCall!;
    expect(path).toBe(`users/u1/attachments/${id}`);
    expect(opts).toBeUndefined();
    expect(isServerTime(data['createdAt'])).toBe(true);
    expect(data['updatedAt']).toBe(data['createdAt']);
    expect(data).toMatchObject({
      kind: 'link',
      name: 'https://example.com/seeds',
      url: 'https://example.com/seeds',
      toRead: true,
      read: false,
      createdBy: 'user',
    });
    // At once, offline too, its pending time read as now.
    expect(reading.queue()).toEqual([
      expect.objectContaining({ id, url: 'https://example.com/seeds', savedAt: NOW_MS }),
    ]);
    db.online();
    expect(reading.save('not a link')).toBeUndefined();
    expect(reading.save('javascript:alert(1)')).toBeUndefined();
    reading.setRead('x', true);
    const [markPath, mark, markOpts] = db.set.mock.lastCall!;
    expect([markPath, Object.keys(mark), mark['read'], markOpts]).toEqual([
      'users/u1/attachments/x',
      ['read', 'updatedAt'],
      true,
      { merge: true },
    ]);
    expect(isServerTime(mark['updatedAt'])).toBe(true);
  });

  it('holds a link saved while the account restores, and writes it once known', () => {
    const { reading, db, user } = setup();
    user.set(undefined);
    TestBed.tick();
    const id = reading.save('https://example.com/later');
    expect(db.set).not.toHaveBeenCalled();
    // On the device, so a reload before sign-in keeps it.
    expect(JSON.parse(localStorage.getItem(PENDING_LINKS_KEY)!)).toEqual([
      { id, url: 'https://example.com/later' },
    ]);
    user.set({ uid: 'u1' } as User);
    TestBed.tick();
    expect(db.set.mock.lastCall![0]).toBe(`users/u1/attachments/${id}`);
    expect(localStorage.getItem(PENDING_LINKS_KEY)).toBeNull();
  });

  it('finds one with its article, and says when the queue is read (2026-12-25)', () => {
    const { reading, db, user } = setup();
    expect(reading.loaded()).toBe(true);
    db.load(QUEUE, [
      {
        id: 'a',
        data: {
          kind: 'link',
          name: 'Seeds',
          toRead: true,
          read: true,
          textPath: 'users/u1/attachments/a/text_page.txt',
          readerState: 'done',
          readerContent: 'Sow them.',
          updatedAt: stamp(NOW_MS),
        },
      },
      { id: 'b', data: { kind: 'link', toRead: true, readerState: 'odd', readerContent: 7 } },
    ]);
    expect(reading.find('a')).toMatchObject({
      read: true,
      hasText: true,
      readerState: 'done',
      readerContent: 'Sow them.',
      updatedAt: NOW_MS,
    });
    expect(Object.keys(reading.find('b')!)).toEqual(['id', 'kind', 'name', 'read']);
    expect(reading.find('z')).toBeUndefined();
    user.set(null);
    TestBed.tick();
    expect(reading.loaded()).toBe(false);
  });

  it('asks the server for an article, and says why not in words', async () => {
    const { reading, api, user } = setup();
    expect(await reading.fetchArticle('a')).toBeUndefined();
    expect(api.fetchSavedArticle).toHaveBeenCalledWith('a');
    for (const [thrown, said] of [
      [
        'Could not fetch the page: the page answered 404 [503]',
        'Could not fetch the page: the page answered 404',
      ],
      ['Today’s 50 page fetches are used up; try again tomorrow.', undefined],
      ['internal', 'Could not fetch the page. Are you online?'],
    ] as const) {
      api.fetchSavedArticle.mockRejectedValueOnce(new Error(thrown));
      expect(await reading.fetchArticle('a')).toBe(said ?? thrown);
    }
    // Another device's fetch: its answer is on its way.
    api.fetchSavedArticle.mockRejectedValueOnce(new Error('Already fetching it.'));
    expect(await reading.fetchArticle('a')).toBeUndefined();
    user.set(null);
    expect(await reading.fetchArticle('a')).toBe('Sign in first.');
  });

  it('clears what is read off the queue, keeping its record, and puts it back', async () => {
    const { reading, db, user } = setup();
    const kept = { kind: 'link', name: 'Seeds', textPath: 't', createdAt: stamp(1) };
    db.load(QUEUE, [
      { id: 'a', data: { ...kept, toRead: true, read: true } },
      { id: 'b', data: { ...kept, toRead: true, read: false } },
      { id: 'c', data: { ...kept, toRead: true, read: true } },
    ]);
    expect(reading.done().map((i) => i.id)).toEqual(['a', 'c']);
    expect(reading.clearRead()).toEqual(['a', 'c']);
    await Promise.resolve();
    expect(reading.queue().map((i) => i.id)).toEqual(['b']);
    const stored = await db.getDoc(`${QUEUE}/a`);
    expect(stored).toMatchObject({ ...kept, toRead: false, read: true });
    reading.putBack(['a', 'c']);
    await Promise.resolve();
    expect(reading.done().map((i) => i.id)).toEqual(['a', 'c']);

    // Saved again from the Reader: a cleared one is back to read; one still here stays as it is.
    reading.requeue('a');
    await Promise.resolve();
    expect(reading.find('a')?.read).toBe(true);
    reading.clearRead();
    await Promise.resolve();
    reading.requeue('a');
    await Promise.resolve();
    expect(reading.find('a')?.read).toBe(false);
    expect(reading.find('c')).toBeUndefined();
    user.set(null);
    TestBed.tick();
    db.commit.mockClear();
    reading.putBack(['c']);
    expect(db.commit).not.toHaveBeenCalled();
  });

  it('keeps one saved again before the queue is first read, and decides then', async () => {
    const { reading, db } = setup({ held: true });
    const kept = { kind: 'link', name: 'Seeds', read: true, createdAt: stamp(1) };
    db.load(QUEUE, [
      { id: 'cleared', data: { ...kept, toRead: false } },
      { id: 'here', data: { ...kept, toRead: true } },
    ]);
    reading.requeue('cleared');
    reading.requeue('here');
    expect(db.commit).not.toHaveBeenCalled();
    db.serve(QUEUE);
    await Promise.resolve();
    expect(db.commit).toHaveBeenCalledOnce();
    expect(reading.find('cleared')?.read).toBe(false);
    expect(reading.find('here')?.read).toBe(true);
  });

  it('knows a link', () => {
    expect(linkOf('http://a.test/b')?.hostname).toBe('a.test');
    expect(linkOf('ftp://a.test')).toBeUndefined();
    expect(linkOf('')).toBeUndefined();
  });
});
