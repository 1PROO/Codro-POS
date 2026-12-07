import { expect, type Page } from '@playwright/test';
import { ar } from '../../apps/web/src/i18n/ar.ts';

export async function loginViaUi(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await page.goto('/');
  await page.locator('input[name="username"]').fill(username);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole('button', { name: ar.login.submit }).click();
  await expect(
    page.getByRole('heading', { name: new RegExp(`^${ar.home.welcome}`) }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: ar.nav.logout })).toBeVisible();
}

export async function logoutViaUi(page: Page): Promise<void> {
  await page.getByRole('button', { name: ar.nav.logout }).click();
  await expect(
    page.getByRole('heading', { name: ar.login.title }),
  ).toBeVisible();
}
