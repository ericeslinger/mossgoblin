import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AttachmentsService } from '../attachments/attachments.service';
import { FakeAttachments } from '../testing/fakes';
import { Reading, UNDO_MS } from './reading';
import { type ReadingItem, ReadingService } from './reading.service';

async function render(items: ReadingItem[]) {
  const queue = signal(items);
  let taken: ReadingItem[] = [];
  const reading = {
    queue,
    unread: computed(() => queue().filter((i) => !i.read)),
    done: computed(() => queue().filter((i) => i.read)),
    doneOpen: signal(false),
    save: vi.fn((text: string) => (text.startsWith('https://') ? 'r9' : undefined)),
    setRead: vi.fn((id: string, read: boolean) =>
      queue.update((l) => l.map((i) => (i.id === id ? { ...i, read } : i))),
    ),
    clearRead: vi.fn(() => {
      taken = queue().filter((i) => i.read);
      queue.update((l) => l.filter((i) => !i.read));
      return taken.map((i) => i.id);
    }),
    putBack: vi.fn((_ids: readonly string[]) => queue.update((l) => [...l, ...taken])),
  };
  await TestBed.configureTestingModule({
    imports: [Reading],
    providers: [
      provideRouter([]),
      { provide: ReadingService, useValue: reading },
      { provide: AttachmentsService, useValue: new FakeAttachments() },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(Reading);
  await fixture.whenStable();
  return { el: fixture.nativeElement as HTMLElement, reading, fixture };
}

describe('Reading', () => {
  it('lists the queue, saves a link, and marks things read', async () => {
    const { el, reading, fixture } = await render([
      { id: 'a', kind: 'link', name: 'Seeds', url: 'https://x.test/s', read: false, savedAt: 1 },
      { id: 'b', kind: 'pdf', name: 'Paper', read: true, pages: 3, noteId: 'n1' },
      {
        id: 'c',
        kind: 'link',
        name: 'Gone',
        url: 'https://x.test/g',
        read: false,
        importError: 'the page answered 404',
      },
    ]);
    // Unread first, then what is read, in its fold.
    const rows = [...el.querySelectorAll('ul li')];
    expect(rows[2].closest('ul')!.getAttribute('aria-label')).toBe('Read');
    expect(rows.map((r) => r.querySelector('.name')!.textContent!.trim())).toEqual([
      'Seeds',
      'Gone',
      'Paper',
    ]);
    // A link opens here, in the app, one that could not be fetched too (2026-12-25).
    expect(rows[0].querySelector('a')!.getAttribute('href')).toBe('/reading/a');
    expect(rows[0].querySelector('a')!.getAttribute('target')).toBeNull();
    expect(rows[1].querySelector('a')!.getAttribute('href')).toBe('/reading/c');
    expect(rows[2].querySelector('a')!.getAttribute('href')).toBe('/n/n1');
    expect(rows[2].textContent).toContain('PDF, 3 pages');
    expect(rows[1].textContent).toContain('Could not fetch: the page answered 404');

    el.querySelector<HTMLButtonElement>('[aria-label="Mark read: Seeds"]')!.click();
    expect(reading.setRead).toHaveBeenCalledWith('a', true);
    el.querySelector<HTMLButtonElement>('[aria-label="Mark unread: Paper"]')!.click();
    expect(reading.setRead).toHaveBeenCalledWith('b', false);

    const input = el.querySelector<HTMLInputElement>('input[type=url]')!;
    input.value = 'nonsense';
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(el.querySelector('[role=status]')!.textContent).toContain('not a link');
    input.value = 'https://example.com/paper';
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(reading.save).toHaveBeenLastCalledWith('https://example.com/paper');
    expect(input.value).toBe('');
    expect(el.querySelector('[role=status]')!.textContent).toContain('Saved');
  });

  it('folds what is read, clears it, and puts it back with Undo', async () => {
    const { el, reading, fixture } = await render([
      { id: 'a', kind: 'link', name: 'Seeds', url: 'https://x.test/s', read: true },
      { id: 'b', kind: 'link', name: 'Soil', url: 'https://x.test/o', read: true },
      { id: 'c', kind: 'link', name: 'Sun', url: 'https://x.test/u', read: false },
    ]);
    vi.useFakeTimers();
    try {
      document.body.append(el);
      const button = (name: string) =>
        [...el.querySelectorAll('button')].find((b) => b.textContent!.trim() === name);
      const settle = async () => {
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(100);
      };
      const fold = el.querySelector<HTMLButtonElement>('#reading-fold')!;
      expect(fold.textContent).toContain('Read (2)');
      expect(fold.getAttribute('aria-expanded')).toBe('false');
      expect(el.querySelector<HTMLElement>('#reading-done')!.hidden).toBe(true);
      expect(button('Clear read')).toBeUndefined();

      // The last unread one read: the fold has the focus.
      el.querySelector<HTMLButtonElement>('#mark-c')!.click();
      await settle();
      expect(el.textContent).toContain('Everything here is read.');
      expect(document.activeElement?.id).toBe('reading-fold');
      fold.click();
      await settle();
      expect(el.querySelector<HTMLElement>('#reading-done')!.hidden).toBe(false);
      // One made unread again: the focus goes on to the next that is read.
      el.querySelector<HTMLButtonElement>('#mark-a')!.click();
      await settle();
      expect(document.activeElement?.id).toBe('mark-b');

      button('Clear read')!.click();
      await settle();
      expect(reading.clearRead).toHaveBeenCalledOnce();
      expect(el.querySelector('.cleared')!.textContent).toContain('Cleared 2 from the queue.');
      expect(el.querySelector('#reading-fold')).toBeNull();
      expect(document.activeElement?.id).toBe('reading-undo');
      button('Undo')!.click();
      await settle();
      expect(reading.putBack).toHaveBeenCalledExactlyOnceWith(['b', 'c']);
      expect(el.querySelector('.cleared')).toBeNull();
      expect(document.activeElement?.id).toBe('reading-fold');

      // Cleared again and left: Undo goes, and the focus stays in the lists.
      button('Clear read')!.click();
      await settle();
      await vi.advanceTimersByTimeAsync(UNDO_MS);
      await settle();
      expect(el.querySelector('.cleared')).toBeNull();
      expect(document.activeElement?.classList).toContain('lists');
      el.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens a PDF in a tab made within the tap, and says why it cannot', async () => {
    const { el, fixture } = await render([{ id: 'p', kind: 'pdf', name: 'Paper', read: false }]);
    const fake = TestBed.inject(AttachmentsService) as unknown as FakeAttachments;
    const tab = { location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    fake.full.mockResolvedValue('blob:local/1');
    el.querySelector<HTMLButtonElement>('button.name')!.click();
    await vi.waitFor(() => expect(tab.location.href).toBe('blob:local/1'));
    // A blocked tab, with the file at hand.
    open.mockReturnValue(null);
    el.querySelector<HTMLButtonElement>('button.name')!.click();
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(el.querySelector('[role=status]')?.textContent).toContain('blocked the new tab'),
    );
    // No file to be had: the tab closes.
    open.mockReturnValue(tab as unknown as Window);
    fake.full.mockResolvedValue(undefined);
    el.querySelector<HTMLButtonElement>('button.name')!.click();
    await vi.waitFor(() => expect(tab.close).toHaveBeenCalled());
    open.mockRestore();
  });
});
