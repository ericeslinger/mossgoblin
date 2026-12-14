import { HttpsError } from 'firebase-functions/v2/https';
import { noPlanCounts } from '@mossgoblin/schema';
import { describe, expect, it, vi } from 'vitest';
import { ToolError } from '../mcp/tools';
import type { MigrateResult } from '../mcp/tools/migrate-kitchen';
import { MIGRATE_BUDGET_MS, migrateKitchenFor, sortKitchenFor } from './callables';

// The migrateKitchen callable's handler (#392 stage 2c; review of #397,
// 2026-12-06): who may call it, what it asks for, and how it stops.

const answer: MigrateResult = {
  dryRun: true,
  recipes: 0,
  done: 0,
  todo: 0,
  items: { exact: 0, otherName: 0, probably: 0, none: 0, pinned: 0 },
  created: 0,
  refused: { count: 0, ids: [] },
  left: 0,
  pantry: {
    state: 'todo',
    note: true,
    counts: {
      items: 0,
      matched: 0,
      created: 0,
      near: 0,
      left: 0,
      long: 0,
      otherNotes: 0,
      notItems: { headings: 0, checkboxes: 0, other: 0 },
    },
  },
  list: {
    state: 'waiting',
    note: false,
    counts: { lines: 0, bought: 0, own: 0, planned: 0, left: 0, staples: 0, staplesUnsure: 0 },
  },
  plan: {
    state: 'waiting',
    counts: noPlanCounts(),
  },
};

describe('migrateKitchenFor', () => {
  it('refuses a call with no one signed in, reaching nothing', async () => {
    const tools = vi.fn();
    const call = migrateKitchenFor({ data: { run: true } }, tools);
    await expect(call).rejects.toBeInstanceOf(HttpsError);
    await expect(call).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(tools).not.toHaveBeenCalled();
  });

  it('runs as the caller, a dry run unless run is true, and stops at its budget', async () => {
    let now = 0;
    const migrateKitchen = vi.fn(async (_args: { run: boolean; stop: () => boolean }) => answer);
    const tools = vi.fn(() => ({ migrateKitchen }));
    await migrateKitchenFor({ auth: { uid: 'u1' }, data: null }, tools, () => now);
    await migrateKitchenFor({ auth: { uid: 'u1' }, data: { run: 'yes' } }, tools, () => now);
    await migrateKitchenFor({ auth: { uid: 'u1' }, data: { run: true } }, tools, () => now);
    expect(tools).toHaveBeenCalledWith('u1');
    expect(migrateKitchen.mock.calls.map(([a]) => a.run)).toEqual([false, false, true]);
    const { stop } = migrateKitchen.mock.calls[2][0];
    expect(stop()).toBe(false);
    now = MIGRATE_BUDGET_MS + 1;
    expect(stop()).toBe(true);
  });

  it('says a refusal as failed-precondition', async () => {
    const tools = () => ({
      migrateKitchen: async () => {
        throw new ToolError('Kitchen is off');
      },
    });
    await expect(migrateKitchenFor({ auth: { uid: 'u1' }, data: {} }, tools)).rejects.toMatchObject(
      { code: 'failed-precondition', message: 'Kitchen is off' },
    );
  });
});

// The sortKitchen callable's handler (2026-12-14): who may call it, and
// what it does with no sorter here.
describe('sortKitchenFor', () => {
  const counts = {
    asked: 1,
    seen: 0,
    left: 0,
    filled: 1,
    offered: 0,
    quiet: 1,
    unanswered: 0,
    dropped: 0,
    failed: 0,
  };
  const sorter = async () => ({ answers: [] });

  it('refuses a call with no one signed in, reading nothing', async () => {
    const tools = vi.fn();
    await expect(sortKitchenFor({}, tools, sorter)).rejects.toThrow(HttpsError);
    expect(tools).not.toHaveBeenCalled();
  });

  it('asks nothing without a sorter, and runs for the signed-in uid', async () => {
    const sortKitchen = vi.fn(async () => counts);
    const tools = vi.fn(() => ({ sortKitchen }));
    expect(await sortKitchenFor({ auth: { uid: 'u1' } }, tools, null)).toMatchObject({
      off: 'no sorter',
      asked: 0,
    });
    expect(tools).not.toHaveBeenCalled();
    expect(await sortKitchenFor({ auth: { uid: 'u1' } }, tools, sorter)).toEqual(counts);
    expect(tools).toHaveBeenCalledWith('u1');
    expect(sortKitchen).toHaveBeenCalledWith(sorter);
  });

  it('says a refusal as failed-precondition', async () => {
    const tools = () => ({
      sortKitchen: async () => {
        throw new ToolError('no');
      },
    });
    await expect(sortKitchenFor({ auth: { uid: 'u1' } }, tools, sorter)).rejects.toMatchObject({
      code: 'failed-precondition',
    });
  });
});
