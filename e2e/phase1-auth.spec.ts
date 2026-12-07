import { expect, test } from '@playwright/test';
import { ar } from '../apps/web/src/i18n/ar.ts';
import { loginViaUi } from './helpers/auth.ts';
import {
  closeTestDb,
  E2E_USERS,
  listActiveSessionsForUser,
  listAuditLogsForStore,
  resetE2eDb,
  type SeededE2eContext,
} from './helpers/db.ts';

let seeded: SeededE2eContext;

test.beforeEach(async () => {
  seeded = await resetE2eDb();
});

test.afterAll(async () => {
  await closeTestDb();
});

test('owner logs in and can access /users management view', async ({
  page,
}) => {
  await loginViaUi(page, E2E_USERS.owner.username, E2E_USERS.owner.password);

  await page.getByRole('button', { name: ar.nav.users }).click();
  await expect(page).toHaveURL(/\/users$/);
  await expect(
    page.getByRole('heading', { name: ar.users.createTitle }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: ar.users.listTitle }),
  ).toBeVisible();
  await expect(page.getByText(E2E_USERS.cashier.fullName)).toBeVisible();

  const ownerSessions = await listActiveSessionsForUser(
    seeded.store.id,
    seeded.users.owner.id,
  );
  expect(ownerSessions.length).toBeGreaterThanOrEqual(1);
});

test('cashier logs in and opening /users shows access-denied view', async ({
  page,
}) => {
  await loginViaUi(
    page,
    E2E_USERS.cashier.username,
    E2E_USERS.cashier.password,
  );

  await expect(page.getByRole('button', { name: ar.nav.users })).toBeHidden();

  await page.goto('/users');
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(ar.users.forbiddenTitle);
  await expect(alert).toContainText(ar.users.forbiddenMessage);
  await expect(
    page.getByRole('heading', { name: ar.users.createTitle }),
  ).toBeHidden();
});

test('6 consecutive bad logins trigger rate limit message', async ({
  page,
}) => {
  const probeUsername = 'rate_limit_probe';
  await page.goto('/');

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    await page.locator('input[name="username"]').fill(probeUsername);
    await page.locator('input[name="password"]').fill('WrongPassword123!');
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/auth/login') &&
          res.request().method() === 'POST',
      ),
      page.getByRole('button', { name: ar.login.submit }).click(),
    ]);
    expect(response.status()).toBe(401);
    await expect(page.getByRole('alert')).toContainText(
      ar.errors.INVALID_CREDENTIALS,
    );
  }

  await page.locator('input[name="username"]').fill(probeUsername);
  await page.locator('input[name="password"]').fill('WrongPassword123!');
  const [rateLimitedResponse] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/auth/login') &&
        res.request().method() === 'POST',
    ),
    page.getByRole('button', { name: ar.login.submit }).click(),
  ]);
  expect(rateLimitedResponse.status()).toBe(429);
  await expect(page.getByRole('alert')).toContainText(ar.errors.RATE_LIMITED);

  const logs = await listAuditLogsForStore(
    seeded.store.id,
    'auth.login_rate_limited',
  );
  expect(logs.length).toBeGreaterThanOrEqual(1);
});
