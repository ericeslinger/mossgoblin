import { TestBed } from '@angular/core/testing';
import { ONLINE } from '../platform/platform';
import { KITCHEN_SORT_API, KitchenSort, type KitchenSortResult, sortWords } from './kitchen-sort';

// Sort ingredients (2026-12-14): one press asks the server, and says
// what it did in words; offline it asks nothing.

const result = (over: Partial<KitchenSortResult> = {}): KitchenSortResult => ({
  asked: 3,
  seen: 0,
  left: 0,
  filled: 2,
  offered: 1,
  quiet: 2,
  unanswered: 0,
  dropped: 0,
  failed: 0,
  ...over,
});

async function render(answer: () => Promise<KitchenSortResult>, online = true) {
  const api = { sort: vi.fn(answer) };
  await TestBed.configureTestingModule({
    imports: [KitchenSort],
    providers: [
      { provide: KITCHEN_SORT_API, useValue: api },
      { provide: ONLINE, useValue: () => online },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(KitchenSort);
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const status = () => el.querySelector('[role="status"]')?.textContent?.trim();
  const press = async () => {
    el.querySelector('button')!.click();
    await fixture.whenStable();
  };
  return { api, el, status, press };
}

describe('KitchenSort', () => {
  it('has its status region from the start, and says what a press did', async () => {
    const { api, status, press } = await render(async () => result());
    expect(status()).toBe('');
    await press();
    expect(api.sort).toHaveBeenCalledTimes(1);
    expect(status()).toBe(
      'Sorted 3: 2 ingredients filed under a section, 1 suggestion kept to show you later.',
    );
  });

  it('asks nothing offline, and says when it did not finish', async () => {
    const offline = await render(async () => result(), false);
    await offline.press();
    expect(offline.api.sort).not.toHaveBeenCalled();
    expect(offline.status()).toBe('Sorting needs the network; try again when you are online.');
    TestBed.resetTestingModule();
    const failing = await render(async () => {
      throw new Error('internal');
    });
    await failing.press();
    expect(failing.status()).toBe('Sorting did not finish; try again later.');
  });
});

describe('sortWords', () => {
  it('says why nothing ran', () => {
    expect(sortWords(result({ off: 'not moved' }))).toMatch(/once Kitchen has moved/);
    expect(sortWords(result({ off: 'no sorter' }))).toBe('Sorting is not set up on this server.');
    expect(sortWords(result({ asked: 0, filled: 0, offered: 0 }))).toBe('Nothing new to sort.');
  });

  it('says what could not be sorted and what is left', () => {
    expect(
      sortWords(result({ asked: 2, filled: 0, offered: 0, unanswered: 1, failed: 1, left: 5 })),
    ).toBe(
      'Looked at 2; nothing to change. 1 item got no answer it could trust. ' +
        '1 item could not be sorted now; press again later. 5 more wait; press again.',
    );
  });
});
