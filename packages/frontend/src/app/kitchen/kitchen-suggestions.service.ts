import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import {
  KitchenSuggestionDef,
  type KitchenSuggestionValue,
  type ShownSuggestion,
  shownSuggestions,
  sortSeen,
} from '@mossgoblin/schema';
import { AuthService } from '../auth.service';
import { type RecordBatchWrite, type RecordQuery, RecordStores } from '../data/records';
import { ModulesService } from '../modules/modules.service';
import { NoteKeyService } from '../notes/note-key.service';
import { IngredientsService, type Refusal } from './ingredients.service';

export type { ShownSuggestion } from '@mossgoblin/schema';

/**
 * The suggestions from sorting Kitchen's ingredients (stage 2, Eric,
 * 2026-12-14; DESIGN.md, Kitchen, Sorting ingredients): one live read of
 * the open ones while Kitchen is on, through the record store and the
 * persistent cache, opened with the note key; each checked against the
 * ingredients as they are now (`shownSuggestions`), so one about an
 * ingredient merged away, deleted or renamed, or whose offer no longer
 * applies, is passed over.
 *
 * Accept and Dismiss are each one merge of the record, never awaited:
 * Dismiss sets `state` dismissed; Accept sets it taken, and for an
 * ingredient `seen` of the names it then has, so the server does not
 * ask about the change, in one batch with the ingredient writes that
 * already exist (IngredientsService: a merge, names, a section, a new
 * ingredient). Accept on a merge is confirmed by the screen first.
 */
@Injectable({ providedIn: 'root' })
export class KitchenSuggestionsService {
  private readonly stores = inject(RecordStores);
  private readonly auth = inject(AuthService);
  private readonly keys = inject(NoteKeyService);
  private readonly modules = inject(ModulesService);
  private readonly ingredients = inject(IngredientsService);
  private readonly store = this.stores.of(KitchenSuggestionDef);
  private readonly live = signal<RecordQuery<KitchenSuggestionValue> | undefined>(undefined);

  constructor() {
    effect((onCleanup) => {
      const uid = this.auth.user()?.uid;
      if (!uid || !this.modules.kitchen()) return;
      // Only the open ones: taken, dismissed and none are kept for the
      // server's sake and are never shown.
      const query = untracked(() => this.store.listen(uid, { where: [['state', '==', 'open']] }));
      this.live.set(query);
      onCleanup(() => {
        query.stop();
        this.live.set(undefined);
      });
    });
  }

  /** The key's digest of an ingredient's names, as the server keeps it; undefined before the key. */
  private readonly seenOf = computed(() => {
    const key = this.keys.key();
    return key ? (names: readonly string[]) => sortSeen(key, names) : undefined;
  });

  /**
   * The open suggestions that still apply, by the words they are about.
   * None before the key is here (their words are sealed) or before the
   * ingredients are read.
   */
  readonly shown = computed<readonly ShownSuggestion[]>(() => {
    const seenOf = this.seenOf();
    if (!seenOf || !this.ingredients.heard()) return [];
    const recs = (this.live()?.reads() ?? []).flatMap((r) =>
      r.value && !r.locked.length ? [{ id: r.id, value: r.value }] : [],
    );
    const ings = { list: this.ingredients.all(), index: this.ingredients.index() };
    return shownSuggestions(recs, ings, seenOf).sort((a, b) =>
      this.subjectOf(a).localeCompare(this.subjectOf(b)),
    );
  });

  /** What a suggestion is about, in words: the ingredient's first name, or the line. */
  subjectOf(s: ShownSuggestion): string {
    if (s.about === 'line') return s.item ?? '';
    return this.ingredients.find(s.subject ?? '')?.names[0] ?? '';
  }

  /** Dismiss: the record marked dismissed, nothing else changed. */
  dismiss(s: ShownSuggestion): Refusal {
    const uid = this.auth.user()?.uid;
    if (!uid) return 'One moment: you are not signed in yet.';
    const write = this.store.write(uid, s.id, this.answer('dismissed'), { remove: ['agent'] });
    if (!write.held) {
      write.done.catch((err: unknown) => console.warn('suggestion not answered', err));
    }
    return undefined;
  }

  /**
   * Accept: what the suggestion offers, done with the ingredient writes
   * that exist, and the record marked taken in the same batch. Gives why
   * not, in words for Eric, or undefined.
   */
  accept(s: ShownSuggestion): Refusal {
    const seenOf = this.seenOf();
    if (!seenOf) return 'One moment: this device is still opening your data.';
    const taken = (names?: readonly string[]): RecordBatchWrite => ({
      def: KitchenSuggestionDef,
      id: s.id,
      set: { ...this.answer('taken'), ...(names ? { seen: seenOf(names) } : {}) },
      remove: ['agent'],
    });
    switch (s.act) {
      case 'merge':
        // The ingredient merged away has no names after; the record's id
        // is its, so it is not asked about again.
        return this.ingredients.merge(s.keep, s.gone, [taken()]);
      case 'rename': {
        const ing = this.ingredients.find(s.ingredient);
        if (!ing) return 'That ingredient is not here any more.';
        const names = s.names ?? ing.names;
        return this.ingredients.update(
          s.ingredient,
          { ...(s.names ? { names: s.names } : {}), ...(s.section ? { section: s.section } : {}) },
          [taken(names)],
        );
      }
      case 'also': {
        const ing = this.ingredients.find(s.ingredient);
        if (!ing) return 'That ingredient is not here any more.';
        return this.ingredients.update(s.ingredient, { names: [...ing.names, s.name] }, [taken()]);
      }
      case 'add': {
        const made = this.ingredients.add(s.names[0], s.names.slice(1), {
          section: s.section,
          alongside: [taken()],
        });
        return 'refused' in made ? made.refused : undefined;
      }
    }
  }

  private answer(state: 'taken' | 'dismissed') {
    return { state, updatedAt: new Date(), updatedBy: 'user' };
  }
}
