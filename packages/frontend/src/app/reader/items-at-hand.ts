import { Injectable, type Signal, signal } from '@angular/core';
import type { ItemRecord } from './item-record';

/**
 * The Reader's articles, for a screen outside it that would show one
 * only if it is here already (2026-12-25): injecting ItemsService
 * starts the shelves' listeners, so it says here that it is made.
 */
@Injectable({ providedIn: 'root' })
export class ItemsAtHand {
  private readonly from = signal<Signal<readonly ItemRecord[]> | undefined>(undefined);

  /** ItemsService's own, once it is made. */
  offer(items: Signal<readonly ItemRecord[]>): void {
    this.from.set(items);
  }

  /** The article whose Save for later made this reading-queue record. */
  savedAs(attachmentId: string): ItemRecord | undefined {
    return this.from()?.().find((i) => i.attachmentId === attachmentId);
  }
}
