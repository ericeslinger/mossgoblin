import { describe, expect, it } from 'vitest';
import { readSortReply, sortRequest } from '@mossgoblin/schema';
import { standInKitchenSorter, standInRecipePages, standInRecipeReader } from './stand-in.emulator';

// The emulator build's recipe stand-ins (2026-11-14): a site that
// refuses, and a scripted reader, under the functions emulator only.
const EMULATOR = { FUNCTIONS_EMULATOR: 'true', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8180' };
const at = { url: 'https://refused.invalid/potatoes', title: '' };

describe('the recipe stand-ins (emulator build)', () => {
  it('refuses refused.invalid as a licensing site does', async () => {
    await expect(standInRecipePages(EMULATOR)!('https://refused.invalid/potatoes')).rejects.toThrow(
      'this site does not let Mossgoblin read its pages (it answered 402)',
    );
  });

  it('reads a plainly written recipe, and nothing else', async () => {
    const read = standInRecipeReader(EMULATOR)!;
    const text = 'Potatoes\nIngredients\n2 potatoes\nMethod\nSlice.\nBake.\nNotes\nGood.';
    await expect(read({ ...at, text })).resolves.toEqual({
      name: 'Potatoes',
      ingredients: ['2 potatoes'],
      method: ['Slice.', 'Bake.'],
    });
    await expect(read({ ...at, text: 'Terms of use' })).resolves.toBeUndefined();
  });

  it('sorts as a journey can foresee, through the strict reading (2026-12-14)', async () => {
    const req = sortRequest(
      [
        { id: '1', words: 'sumac' },
        { id: '2', words: '2 large eggs' },
        { id: '3', words: 'dried spices mix' },
      ],
      ['Produce', 'Spices'],
      [{ id: 'i-' + 'E'.repeat(22), names: ['eggs'] }],
    );
    const read = readSortReply(await standInKitchenSorter(EMULATOR)!(req), req);
    expect(read.dropped).toEqual([]);
    expect(read.answers).toEqual([
      { id: '1', section: 'Produce' },
      { id: '2', section: 'Produce', same: 'i-' + 'E'.repeat(22) },
      { id: '3', section: 'Spices' },
    ]);
  });

  it('answers nothing off the emulator', () => {
    expect(standInKitchenSorter({})).toBeUndefined();
    expect(standInRecipePages({})).toBeUndefined();
    expect(standInRecipeReader({ FUNCTIONS_EMULATOR: 'true' })).toBeUndefined();
  });
});
