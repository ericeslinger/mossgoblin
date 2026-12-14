import { describe, expect, it } from 'vitest';
import { ingredientSortWanted, newlyPlanned } from './sort';

// When Kitchen's sorting triggers ask (2026-12-14): decided from a
// write's plain fields, so the run's own writes, a cleared section and
// a tick on the list ask nothing.

const T = Date.parse('2026-12-14T14:00:00Z');
const names = (...n: string[]) => n.map((x) => `mg1.${x}`);

describe('an ingredient write', () => {
  it('asks when the ingredient is made or its names change', () => {
    expect(ingredientSortWanted(undefined, { names: names('a') })).toBe(true);
    expect(ingredientSortWanted({ names: names('a') }, { names: names('a', 'b') })).toBe(true);
    expect(ingredientSortWanted({ names: names('a') }, { names: names('c') })).toBe(true);
  });

  it('asks nothing for its own section fill, a section cleared, or a removal', () => {
    const before = { names: names('a'), updatedBy: 'user' };
    expect(ingredientSortWanted(before, { ...before, section: 'x', updatedBy: 'claude' })).toBe(
      false,
    );
    expect(ingredientSortWanted({ ...before, section: 'x' }, before)).toBe(false);
    expect(ingredientSortWanted(before, undefined)).toBe(false);
    expect(ingredientSortWanted(before, { section: 'x' })).toBe(false);
  });
});

describe('a week write', () => {
  const week = (slots: Record<string, unknown>) => ({ start: '2026-12-14', slots });

  it('asks about the recipes it newly plans, not made', () => {
    const before = week({ 'Mon-dinner': { dishes: [{ recipe: 'r1' }] } });
    const after = week({
      'Mon-dinner': { dishes: [{ recipe: 'r1' }] },
      'Tue-dinner': { dishes: [{ recipe: 'r2' }, { recipe: 'r3' }] },
      'Wed-dinner': { dishes: [{ recipe: 'r4' }], made: true },
    });
    expect(newlyPlanned('2026-12-14', before, after, T)).toEqual(['r2', 'r3']);
    expect(newlyPlanned('2026-12-14', undefined, after, T)).toEqual(['r1', 'r2', 'r3']);
  });

  it('asks nothing for a tick, a dish moved, a removal, or a week far from now', () => {
    const before = week({ 'Mon-dinner': { dishes: [{ recipe: 'r1' }] } });
    expect(newlyPlanned('2026-12-14', before, { ...before, list: { x: {} } }, T)).toEqual([]);
    expect(
      newlyPlanned('2026-12-14', before, week({ 'Fri-dinner': { dishes: [{ recipe: 'r1' }] } }), T),
    ).toEqual([]);
    expect(newlyPlanned('2026-12-14', before, undefined, T)).toEqual([]);
    expect(newlyPlanned('2026-11-02', undefined, before, T)).toEqual([]);
    expect(newlyPlanned('2027-01-04', undefined, before, T)).toEqual([]);
    expect(newlyPlanned('2026-12-07', undefined, before, T)).toEqual(['r1']);
    expect(newlyPlanned('2026-12-28', undefined, before, T)).toEqual(['r1']);
  });

  it('reads nothing that is not a slot of dishes', () => {
    expect(newlyPlanned('2026-12-14', undefined, { slots: 'x' }, T)).toEqual([]);
    expect(
      newlyPlanned('2026-12-14', undefined, { slots: { a: null, b: { dishes: [{}, 7] } } }, T),
    ).toEqual([]);
  });
});
