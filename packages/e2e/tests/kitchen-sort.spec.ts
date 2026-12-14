import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { connectClaude } from '../src/claude';
import { expect, letItSave, openSettings, signInAs, test } from '../src/fixtures';
import { OWNER } from '../src/personas';

// Sorting Kitchen's ingredients (2026-12-14): once Kitchen has moved to
// its new data, Sort ingredients on the Ingredients screen files an
// ingredient that has no section, and one added afterwards is filed by
// the server on its own. The emulator's scripted sorter stands in for
// Claude: an item goes in the first of his sections one of whose words
// it has, else nowhere (functions, kitchen/stand-in.emulator.ts), so
// baking soda goes under Baking. Written before the move, it is sorted
// only by the press, however late its own trigger runs.
//
// Stage 2 (2026-12-14): what the sorting suggests is shown under
// Suggestions on the same screen. The stand-in finds an item the same
// as an ingredient whose whole name it holds, so large eggs is offered
// as the same as eggs (accepted: a merge, asked first), and a planned
// recipe's "3 fresh eggs" as eggs (dismissed).

async function noSeriousViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const said = (page: Page, text: string | RegExp) =>
  page.getByRole('status').filter({ hasText: text });

/** Today as the page's calendar has it. */
function today(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

test('Sort ingredients files one with no section, and a new one is filed on its own; its suggestions are answered', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signInAs(page, OWNER);
  const call = await connectClaude(page);
  await openSettings(page, 'Modules');
  await page.getByRole('switch', { name: 'Kitchen' }).check();
  await letItSave(page);
  await page.reload();

  // Before the move: one with a section, one without, which nothing sorts yet.
  await call('update_ingredient', { name: 'vanilla', section: 'Baking' });
  await call('update_ingredient', { name: 'baking soda' });
  await call('update_ingredient', { name: 'eggs', section: 'Dairy' });
  await call('update_ingredient', { name: 'large eggs' });
  await call('create_recipe', { name: 'Dal', ingredients: ['1 cup lentils'], method: ['Cook.'] });
  await call('plan_meal', { date: today(), slot: '[[Dal]]' });

  await openSettings(page, 'Modules');
  await page.getByRole('button', { name: 'Move Kitchen to its new data' }).click();
  await expect(said(page, 'meal plan')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Move it' }).click({ timeout: 30_000 });
  await expect(said(page, 'The meal plan is kept on Kitchen’s weeks')).toBeVisible({
    timeout: 60_000,
  });

  await page.goto('/kitchen/recipes');
  await page.getByRole('link', { name: 'Ingredients', exact: true }).click();
  await expect(page).toHaveURL(/\/kitchen\/ingredients$/);
  const unsorted = page.getByRole('list', { name: 'No section' });
  const baking = page.getByRole('list', { name: 'Baking' });
  await expect(unsorted.getByRole('button', { name: /^baking soda/ })).toBeVisible({
    timeout: 15_000,
  });

  // One press: the server files it under one of his sections.
  await page.getByRole('button', { name: 'Sort ingredients' }).click();
  await expect(said(page, 'filed under a section')).toBeVisible({ timeout: 60_000 });
  await expect(baking.getByRole('button', { name: /^baking soda/ })).toBeVisible({
    timeout: 15_000,
  });
  await noSeriousViolations(page);

  // What it suggests is shown under Suggestions: large eggs is eggs.
  const suggestions = page.getByRole('list', { name: 'Suggestions' });
  const large = suggestions.getByRole('listitem').filter({ hasText: 'large eggs' });
  await expect(large).toContainText('large eggs is the same as your eggs.', { timeout: 15_000 });
  await noSeriousViolations(page);
  // Accept on a merge asks first, as Merge does; then it is done.
  await large.getByRole('button', { name: 'Accept: large eggs' }).click();
  await expect(large).toContainText('Merge large eggs into eggs?');
  await large.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(said(page, 'Merged large eggs into eggs.')).toBeVisible();
  await expect(suggestions).toHaveCount(0);
  await expect(unsorted.getByRole('button', { name: /^large eggs/ })).toHaveCount(0);
  await expect(
    page.getByRole('list', { name: 'Dairy' }).getByRole('button', { name: /^eggs/ }),
  ).toContainText('also large eggs');

  // A new one is filed by the server on its own, with no press.
  await page.getByRole('textbox', { name: 'New ingredient' }).fill('baking powder');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(said(page, 'Added baking powder.')).toBeVisible();
  await expect(baking.getByRole('button', { name: /^baking powder/ })).toBeVisible({
    timeout: 30_000,
  });

  // A planned recipe's line that is only probably eggs is offered as
  // eggs (by its trigger or the press, whichever comes first); dismissed,
  // it goes, and nothing about eggs changes.
  await call('create_recipe', {
    name: 'Omelette',
    ingredients: ['3 fresh eggs'],
    method: ['Whisk.'],
  });
  await call('plan_meal', { date: today(), slot: '[[Omelette]]', meal: 'breakfast' });
  await page.getByRole('button', { name: 'Sort ingredients' }).click();
  await expect(said(page, /Nothing new to sort|Looked at/)).toBeVisible({ timeout: 60_000 });
  const fresh = suggestions.getByRole('listitem').filter({ hasText: '3 fresh eggs' });
  await expect(fresh).toContainText(
    '3 fresh eggs in Omelette is your eggs: "fresh eggs" becomes another name for it.',
    {
      timeout: 30_000,
    },
  );
  await fresh.getByRole('button', { name: 'Dismiss: 3 fresh eggs' }).click();
  await expect(said(page, 'Dismissed the suggestion for 3 fresh eggs.')).toBeVisible();
  await expect(suggestions).toHaveCount(0);
  await expect(
    page.getByRole('list', { name: 'Dairy' }).getByRole('button', { name: /^eggs/ }),
  ).not.toContainText('fresh eggs');
  await letItSave(page);
  // Answered, it stays answered after a reload.
  await page.reload();
  await expect(baking.getByRole('button', { name: /^baking soda/ })).toBeVisible({
    timeout: 15_000,
  });
  await expect(suggestions).toHaveCount(0);

  // Pressing again asks about nothing it has asked about.
  await page.getByRole('button', { name: 'Sort ingredients' }).click();
  await expect(said(page, /Nothing new to sort|Looked at/)).toBeVisible({ timeout: 60_000 });
  await expect(suggestions).toHaveCount(0);
});
