import { Component, InjectionToken, inject, signal } from '@angular/core';
import { httpsCallable } from 'firebase/functions';
import { FIREBASE } from '../firebase';
import { ONLINE } from '../platform/platform';

/**
 * What the sortKitchen callable answers (2026-12-14): counts only, never
 * a name or a line (functions, mcp/tools/kitchen-sort.ts, SortCounts).
 */
export interface KitchenSortResult {
  off?: 'kitchen off' | 'not moved' | 'no key' | 'no sorter';
  asked: number;
  seen: number;
  left: number;
  filled: number;
  offered: number;
  quiet: number;
  unanswered: number;
  dropped: number;
  failed: number;
}

/** The callable, behind a token so a spec gives its own. */
export interface KitchenSortApi {
  sort(): Promise<KitchenSortResult>;
}

export const KITCHEN_SORT_API = new InjectionToken<KitchenSortApi>('kitchen-sort-api', {
  providedIn: 'root',
  factory: () => {
    const { functions } = inject(FIREBASE);
    // The function is allowed nine minutes; a press asks about at most
    // 120 items, three calls of the model.
    const call = httpsCallable<unknown, KitchenSortResult>(functions, 'sortKitchen', {
      timeout: 560_000,
    });
    return { sort: async () => (await call({})).data };
  },
});

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a press did, in words for Eric. */
export function sortWords(r: KitchenSortResult): string {
  switch (r.off) {
    case 'kitchen off':
      return 'Kitchen is switched off, so nothing was sorted.';
    case 'not moved':
      return 'Ingredients are sorted once Kitchen has moved to its new data (Settings, Modules, Kitchen).';
    case 'no key':
      // Said in his terms, not the key's (carried from the UI review of
      // #409, 2026-12-14).
      return 'Sorting could not read your ingredients yet; try again in a minute.';
    case 'no sorter':
      return 'Sorting is not set up on this server.';
  }
  if (!r.asked && !r.left) return 'Nothing new to sort.';
  const parts: string[] = [];
  if (r.filled) parts.push(`${count(r.filled, 'ingredient')} filed under a section`);
  // Shown under Suggestions, just below (stage 2, 2026-12-14).
  if (r.offered) parts.push(`${count(r.offered, 'suggestion')} to look at below`);
  // "Looked at", never "Sorted": the count is what was asked about, and
  // an item with no usable answer reads as one that failed, since there
  // is nothing different to do about it (UI review of #409, 2026-12-14).
  let said = parts.length
    ? `Looked at ${r.asked}: ${parts.join(', ')}.`
    : `Looked at ${r.asked}; nothing to change.`;
  const missed = (r.unanswered ?? 0) + (r.failed ?? 0);
  if (missed) said += ` ${count(missed, 'item')} could not be sorted now; press again later.`;
  if (r.left) said += ` ${r.left} more wait; press again.`;
  return said;
}

/**
 * Sort ingredients (Eric, 2026-12-14; DESIGN.md, Kitchen, Sorting
 * ingredients): one press asks the server to sort what is there, every
 * ingredient with no section or a name in recipe words and every line
 * of this and next week's planned recipes no ingredient surely is. The
 * server files a section alone only where there is none; what else it
 * suggests is shown under it, in Suggestions (stage 2). Needs
 * the network and says so; nothing else waits on it. Its status region
 * is on the page from the start, so what it says is announced.
 */
@Component({
  selector: 'app-kitchen-sort',
  template: `
    <div class="sort">
      <button type="button" (click)="sort()" [disabled]="busy()" [attr.aria-busy]="busy()">
        Sort ingredients
      </button>
      <p class="said" role="status">{{ said() }}</p>
    </div>
  `,
  styles: `
    .sort {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
      align-items: center;
      margin-top: var(--space-3);
    }
    button {
      min-height: 44px;
    }
    .said {
      margin: 0;
      color: var(--quiet);
      font-size: 14px;
    }
  `,
})
export class KitchenSort {
  private readonly api = inject(KITCHEN_SORT_API);
  private readonly online = inject(ONLINE);
  protected readonly busy = signal(false);
  protected readonly said = signal('');

  protected async sort(): Promise<void> {
    if (this.busy()) return;
    if (!this.online()) {
      this.said.set('Sorting needs the network; try again when you are online.');
      return;
    }
    this.busy.set(true);
    this.said.set('Sorting…');
    try {
      this.said.set(sortWords(await this.api.sort()));
    } catch {
      this.said.set('Sorting did not finish; try again later.');
    } finally {
      this.busy.set(false);
    }
  }
}
