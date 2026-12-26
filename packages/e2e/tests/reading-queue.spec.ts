import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, letItSave, signInAs, test } from '../src/fixtures';
import { OWNER } from '../src/personas';

// The reading queue (#48): links saved to read later, newest first,
// marked read or unread, reached from Home's tile (Browse until #286).
// A link opens in the app as an article (Eric, 2026-12-25).

const axe = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
};

test('save a link to read later, then mark it read', async ({ page }) => {
  await signInAs(page, OWNER);
  const tile = page
    .getByRole('navigation', { name: 'Modules' })
    .getByRole('link', { name: /^Reading queue/ });
  await page.goto('/home');
  await tile.click();
  await expect(page.getByRole('heading', { name: 'Reading queue', level: 1 })).toBeVisible();

  const link = page.getByRole('textbox', { name: 'Link to save' });
  await link.fill('not a link');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('not a link');
  await link.fill('https://example.com/papers/seeds');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved');

  const queue = page.getByRole('list', { name: 'Reading queue' });
  await expect(queue.getByRole('link', { name: 'https://example.com/papers/seeds' })).toBeVisible();
  await axe(page);

  await queue.getByRole('button', { name: /^Mark read:/ }).click();
  // Read, it folds away under the queue (2026-12-26).
  await expect(queue.getByRole('listitem')).toHaveCount(0);
  const fold = page.getByRole('button', { name: 'Read (1)', exact: true });
  await fold.click();
  const read = page.getByRole('list', { name: 'Read', exact: true });
  await expect(read.getByRole('button', { name: /^Mark unread:/ })).toBeVisible();
  await axe(page);

  // Cleared, and put back; cleared again, it is gone for good.
  const clear = page.getByRole('button', { name: 'Clear read' });
  await clear.click();
  await expect(page.getByRole('status')).toContainText('Cleared 1 from the queue.');
  await expect(fold).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(read.getByRole('listitem')).toHaveCount(1);
  await clear.click();
  await expect(fold).toHaveCount(0);
  // The write lands before the page goes (2026-11-17, #312): a reload
  // within milliseconds of the tap lost such a write under load.
  await letItSave(page);
  await page.goto('/reading');
  await expect(page.getByText('Nothing saved to read.')).toBeVisible();
  await expect(fold).toHaveCount(0);
  await page.goto('/home');
  await expect(tile).toContainText('Nothing waiting');
});

test('a saved page is read in the app, its page a tap away; one that will not load says why', async ({
  page,
}) => {
  await signInAs(page, OWNER);
  await page.goto('/reading');
  const link = page.getByRole('textbox', { name: 'Link to save' });
  const queue = page.getByRole('list', { name: 'Reading queue' });
  const save = async (url: string) => {
    await link.fill(url);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Saved');
  };
  // The server's fixture page (reader/stand-in.emulator.ts), imported as any is.
  await save('https://design.invalid/three-chairs');
  await queue.getByRole('link', { name: 'Three chairs', exact: true }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/reading\/[\w-]+$/);
  await expect(page.getByRole('heading', { name: 'Three chairs', level: 1 })).toBeVisible();
  const body = page.locator('.body');
  await expect(body).toContainText('the full essay');
  await expect(body.getByRole('listitem')).toHaveText(['One', 'Two', 'Three']);
  await expect(body).not.toContainText('Subscribe to the newsletter');
  const open = page.getByRole('link', { name: 'Open the page' });
  await expect(open).toHaveAttribute('href', 'https://design.invalid/three-chairs');
  await expect(open).toHaveAttribute('target', '_blank');
  await axe(page);

  // Opening marked nothing; he does, by hand.
  await page.getByRole('button', { name: 'Mark read' }).click();
  await expect(page.getByRole('button', { name: 'Mark unread' })).toBeVisible();
  await page.getByRole('link', { name: 'Reading queue', exact: true }).click();
  await page.getByRole('button', { name: 'Read (1)', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Mark unread: Three chairs' })).toBeVisible();

  // One the server cannot reach.
  await save('https://gone.invalid/page');
  await expect(queue).toContainText('Could not fetch: gone.invalid is not reachable', {
    timeout: 30_000,
  });
  await queue.getByRole('link', { name: 'https://gone.invalid/page' }).click();
  const status = page.getByRole('status');
  await expect(status).toContainText('Could not fetch the page: gone.invalid is not reachable');
  for (const way of await page.getByRole('link', { name: 'Open the page' }).all()) {
    await expect(way).toHaveAttribute('href', 'https://gone.invalid/page');
  }
  await axe(page);
  // Try again asks the server, which says the same.
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(status).toContainText('Fetching the page');
  await expect(status).toContainText('gone.invalid is not reachable', { timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/reading$/);
});
