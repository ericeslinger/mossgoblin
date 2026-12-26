import { Location } from '@angular/common';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import type { User } from 'firebase/auth';
import { AttachmentsService } from '../attachments/attachments.service';
import { AuthService } from '../auth.service';
import { NOW, ONLINE } from '../platform/platform';
import type { ItemRecord } from '../reader/items.service';
import { ItemsAtHand } from '../reader/items-at-hand';
import { ReaderService } from '../reader/reader.service';
import { FakeDb, fakeStamp, provideFakeDb } from '../testing/fake-db';
import { FakeAttachments } from '../testing/fakes';
import { FETCH_STALE_MS, ReadingArticle } from './reading-article';
import { READING_API } from './reading.service';

@Component({ template: 'queue' })
class QueueStub {}

const NOW_MS = Date.parse('2026-12-25T12:00:00Z');
const QUEUE = 'users/u1/attachments';
const TEXT_PATH = 'users/u1/attachments/a/text_page.txt';
const link = (more: Record<string, unknown> = {}) => ({
  kind: 'link',
  name: 'On seeds',
  url: 'https://seeds.test/on',
  toRead: true,
  read: false,
  createdAt: fakeStamp(NOW_MS - 1000),
  updatedAt: fakeStamp(NOW_MS - 1000),
  ...more,
});
const done = { textPath: TEXT_PATH, readerState: 'done', readerContent: 'Sow them in *spring*.' };

async function open(
  record: Record<string, unknown> | undefined,
  { online = true, held = false, saved = [] as Partial<ItemRecord>[] } = {},
) {
  const db = new FakeDb({ now: () => NOW_MS, ...(held ? { held } : {}) });
  if (record) db.load(QUEUE, [{ id: 'a', data: record }]);
  const net = { online };
  const wantSettings = vi.fn();
  const api = { fetchSavedArticle: vi.fn(async (_id: string): Promise<void> => undefined) };
  TestBed.configureTestingModule({
    providers: [
      ...provideFakeDb(db),
      provideRouter([
        { path: 'reading', component: QueueStub },
        { path: 'reading/:id', component: ReadingArticle },
      ]),
      { provide: AuthService, useValue: { user: signal({ uid: 'u1' } as User) } },
      { provide: NOW, useValue: () => NOW_MS },
      { provide: ONLINE, useValue: () => net.online },
      { provide: READING_API, useValue: api },
      { provide: AttachmentsService, useValue: new FakeAttachments() },
      { provide: ReaderService, useValue: { images: signal(true), wantSettings } },
    ],
  });
  if (saved.length) TestBed.inject(ItemsAtHand).offer(signal(saved as ItemRecord[]));
  const harness = await RouterTestingHarness.create('/reading/a');
  const el = harness.routeNativeElement!;
  const change = async (fields: Record<string, unknown>) => {
    await db.set(`${QUEUE}/a`, fields, { merge: true });
    await harness.fixture.whenStable();
  };
  const status = () =>
    el.querySelector('[role="status"]')?.textContent?.replace(/\s+/g, ' ').trim();
  const button = (name: string) =>
    [...el.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name,
    );
  const key = async (name: string) => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: name, cancelable: true }));
    await harness.fixture.whenStable();
  };
  return { db, net, api, harness, el, change, status, button, key };
}

afterEach(() => vi.useRealTimers());

describe('ReadingArticle', () => {
  it('shows the page’s text here, with the page an icon away, and marks nothing read', async () => {
    const { el, db, status, api } = await open(link(done));
    expect(el.querySelector('h1')?.textContent).toBe('On seeds');
    expect(el.querySelector('.meta')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'seeds.test · saved Dec 25',
    );
    expect(el.querySelector('.body strong')?.textContent).toBe('spring');
    const page = el.querySelector('a[aria-label="Open the page"]')!;
    expect(page.getAttribute('href')).toBe('https://seeds.test/on');
    expect(page.getAttribute('target')).toBe('_blank');
    expect(page.getAttribute('rel')).toBe('noopener noreferrer');
    expect(el.querySelector('a.back')?.getAttribute('href')).toBe('/reading');
    expect(status()).toBeUndefined();
    expect(api.fetchSavedArticle).not.toHaveBeenCalled();
    expect(db.set).not.toHaveBeenCalled();
  });

  it('is marked by hand, and its text is not drawn again for that (2026-11-17)', async () => {
    const { el, button, harness, change } = await open(link(done));
    const strong = el.querySelector('.body strong')!;
    button('Mark read')!.click();
    await harness.fixture.whenStable();
    expect(button('Mark unread')).toBeDefined();
    expect(strong.isConnected).toBe(true);
    await change({ readerContent: 'Other words.' });
    expect(strong.isConnected).toBe(false);
    expect(el.querySelector('.body')?.textContent).toContain('Other words.');
  });

  it('takes the Reader’s keys: m marks, v opens the page, Escape goes back', async () => {
    const { button, key } = await open(link(done));
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await key('m');
    expect(button('Mark unread')).toBeDefined();
    await key('m');
    expect(button('Mark read')).toBeDefined();
    await key('v');
    expect(opened).toHaveBeenCalledWith('https://seeds.test/on', '_blank', 'noopener');
    opened.mockRestore();
    await key('Escape');
    expect(TestBed.inject(Location).path()).toBe('/reading');
  });

  it('says it is fetching a link just saved, then shows it when it lands', async () => {
    const { el, status, change, api } = await open(link());
    expect(status()).toBe('Fetching the page…');
    expect(el.querySelector('.body')).toBeNull();
    // The server's own import does it: nothing is asked for.
    expect(api.fetchSavedArticle).not.toHaveBeenCalled();
    await change(done);
    expect(status()).toBeUndefined();
    expect(el.querySelector('.body')?.textContent).toContain('Sow them');
  });

  it('never fetches for ever: past two minutes it offers Try again', async () => {
    const old = { createdAt: fakeStamp(NOW_MS - FETCH_STALE_MS - 1) };
    const { status, button, api, harness } = await open(link(old));
    expect(status()).toBe('Could not fetch the page: it is taking too long.');
    button('Try again')!.click();
    await harness.fixture.whenStable();
    expect(api.fetchSavedArticle).toHaveBeenCalledWith('a');
  });

  it('gives up while it is watched, too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { status, harness } = await open(link());
    expect(status()).toBe('Fetching the page…');
    vi.advanceTimersByTime(FETCH_STALE_MS);
    harness.detectChanges();
    expect(status()).toBe('Could not fetch the page: it is taking too long.');
  });

  it('counts a claim older than the stale time as lost', async () => {
    const claim = (ago: number) =>
      link({
        textPath: TEXT_PATH,
        readerState: 'working',
        updatedAt: fakeStamp(NOW_MS - ago),
      });
    const { status, change } = await open(claim(1000));
    expect(status()).toBe('Fetching the page…');
    await change({ updatedAt: fakeStamp(NOW_MS - FETCH_STALE_MS - 1) });
    expect(status()).toContain('taking too long');
  });

  it('asks once for one imported before articles were kept, never in a loop', async () => {
    const { api, status, change, el } = await open(link({ textPath: TEXT_PATH }));
    expect(api.fetchSavedArticle).toHaveBeenCalledTimes(1);
    await change({ read: true });
    expect(api.fetchSavedArticle).toHaveBeenCalledTimes(1);
    await change(done);
    expect(status()).toBeUndefined();
    expect(el.querySelector('.body')?.textContent).toContain('Sow them');
  });

  it('offline says the text comes later, and asks for it once online', async () => {
    const { net, status, api, harness } = await open(link({ textPath: TEXT_PATH }), {
      online: false,
    });
    expect(status()).toBe('You are offline. The page’s text arrives once you are online.');
    expect(api.fetchSavedArticle).not.toHaveBeenCalled();
    api.fetchSavedArticle.mockRejectedValue(
      new Error('Today’s 50 page fetches are used up; try again tomorrow.'),
    );
    net.online = true;
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(status()).toContain('used up; try again tomorrow'));
    await harness.fixture.whenStable();
    // Said, and left to Try again.
    expect(api.fetchSavedArticle).toHaveBeenCalledTimes(1);
  });

  it('says why a page could not be read, with the page and Try again', async () => {
    const { el, status, button, api, harness, change } = await open(
      link({ importError: 'the page answered 404' }),
    );
    expect(status()).toBe('Could not fetch the page: the page answered 404');
    const words = [...el.querySelectorAll('a')].find(
      (a) => a.textContent!.trim() === 'Open the page',
    )!;
    expect(words.getAttribute('href')).toBe('https://seeds.test/on');
    expect(words.getAttribute('target')).toBe('_blank');
    expect(api.fetchSavedArticle).not.toHaveBeenCalled();
    let land = () => undefined as void;
    api.fetchSavedArticle.mockImplementationOnce(() => new Promise<void>((r) => (land = r)));
    button('Try again')!.click();
    await harness.fixture.whenStable();
    expect(status()).toBe('Fetching the page…');
    land();
    await harness.fixture.whenStable();
    await change({ readerState: 'failed', readerError: 'could not find the article on the page' });
    expect(status()).toBe('Could not fetch the page: could not find the article on the page');
  });

  it('shows the Reader’s text of a page it could not read, when it is at hand', async () => {
    const words = 'Why celadon is hard, and three recipes that work, told at some length. ';
    const failed = link({ importError: 'the page answered 402' });
    const { el, status } = await open(failed, {
      saved: [{ id: 'i1', attachmentId: 'a', content: words.repeat(2) }],
    });
    expect(status()).toContain('the page answered 402');
    expect(el.textContent).toContain('This is the text the Reader has of it.');
    expect(el.querySelector('.body')?.textContent).toContain('Why celadon is hard');
  });

  it('does not show a line of summary as the text', async () => {
    const { el } = await open(link({ importError: 'the page answered 402' }), {
      saved: [{ id: 'i1', attachmentId: 'a', content: 'Not much.' }],
    });
    expect(el.querySelector('.body')).toBeNull();
  });

  it('says a link became a PDF, and opens it as the queue does', async () => {
    const pdf = link({ kind: 'pdf', name: 'on.pdf' });
    const { el, button, api, change } = await open(pdf);
    expect(el.textContent).toContain('This link is a PDF, not a page.');
    expect(el.querySelector('[aria-label="Open the page"]')).toBeNull();
    expect(api.fetchSavedArticle).not.toHaveBeenCalled();
    const fake = TestBed.inject(AttachmentsService) as unknown as FakeAttachments;
    fake.full.mockResolvedValue('blob:local/1');
    const tab = { location: { href: '' }, close: vi.fn() };
    const opened = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    button('Open the PDF')!.click();
    await vi.waitFor(() => expect(tab.location.href).toBe('blob:local/1'));
    opened.mockRestore();
    await change({ noteId: 'n1' });
    expect(el.querySelector('a[href="/n/n1"]')?.textContent).toBe('Open its note');
  });

  it('says one is not here only once the queue has been read', async () => {
    const { el, db, harness } = await open(undefined, { held: true });
    expect(el.textContent).not.toContain('not in your reading queue');
    db.serve(QUEUE);
    await harness.fixture.whenStable();
    expect(el.textContent).toContain('This is not in your reading queue.');
  });
});
