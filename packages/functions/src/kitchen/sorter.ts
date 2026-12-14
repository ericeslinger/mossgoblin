// What sorts Kitchen's ingredients (2026-12-14; DESIGN.md, Kitchen,
// Sorting ingredients), for the triggers and the callable alike: Claude
// when this deployment is federated with it, as titles and recipe
// import are, or the emulator's scripted stand-in, or nothing. A sorter
// is handed the request and answers the model's reply as parsed JSON,
// untrusted: `readSortReply` (schema, kitchen-sort.ts) reads it.
import type { SortRequest } from '@mossgoblin/schema';
import { federationFromEnv } from '../notes/claude-titler';
import { claudeKitchenSorter } from './claude-kitchen-sorter';
import { standInKitchenSorter } from './stand-in';

/** Asks a model about a batch of items; the reply as parsed, or undefined. */
export type KitchenSorter = (req: SortRequest) => Promise<unknown>;

let sorter: KitchenSorter | null | undefined;

/** The sorter here, made once; null when nothing here can sort. */
export function kitchenSorter(): KitchenSorter | null {
  if (sorter === undefined) {
    const config = federationFromEnv(process.env);
    sorter = standInKitchenSorter(process.env) ?? (config ? claudeKitchenSorter(config) : null);
  }
  return sorter;
}
