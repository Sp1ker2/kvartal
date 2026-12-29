import { expect, test, type Page } from '@playwright/test'

async function buy(page: Page) {
  await page.goto('/')
  await page.getByLabel('Куда везти').selectOption({ index: 60 })
  await page.getByRole('button', { name: 'В корзину: Круассан' }).click()
  await page.getByRole('button', { name: /^Заказать за 150/ }).click()
}

async function openControl(page: Page) {
  await page.goto('/control/')
  await page.getByRole('button', { name: 'Войти без пароля' }).click()
  await expect(page.getByText('Служба платежей')).toBeVisible()
}

test('an order travels from the shop to the door', async ({ page }) => {
  await buy(page)
  const mine = page.getByRole('region', { name: 'Мои заказы' })
  await expect(mine.getByText(/курьер/i)).toBeVisible()
  await expect(page.getByText(/4.850/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Прошлые заказы' }).getByText(/^Доставлен:/)).toBeVisible({ timeout: 80_000 })
  await page.reload()
  await expect(page.getByText(/^Доставлен:/)).toBeVisible()
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByRole('button', { name: /^Заказать за 150/ })).toBeEnabled()
})

test('an order survives a payment outage and the sums agree', async ({ page, context }) => {
  await openControl(page)
  await page.getByRole('button', { name: 'Ответы теряются' }).click()
  await expect(page.getByRole('button', { name: /Ответы теряются.*ещё/ })).toBeDisabled()
  const shop = await context.newPage()
  await buy(shop)
  await expect(shop.getByText('Ждём ответа платёжной системы')).toBeVisible()
  await expect(shop.getByText(/едет курьер|Курьер/).first()).toBeVisible({ timeout: 45_000 })
  await expect(shop.getByText(/4.850/)).toBeVisible() // charged once, although the answers were lost
  await expect(page.getByText('Деньги и товар сходятся')).toBeVisible({ timeout: 30_000 })
})

test('a lost courier hands the parcel over', async ({ page }) => {
  await openControl(page)
  await page.getByRole('button', { name: 'Час пик' }).click()
  await page.waitForTimeout(12_000) // couriers have to pick something up
  await page.getByRole('button', { name: /Курьер пропал/ }).click()
  await expect(page.getByText(/не отвечает, при себе заказ/)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(/передан другому курьеру/)).toBeVisible({ timeout: 45_000 })
})

test('a buyer cannot open the control panel data', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText(/В кошельке 5/)).toBeVisible()
  for (const path of ['state', 'orders']) expect((await page.request.get(`/api/control/${path}`)).status()).toBe(401)
})

test('the theme is shared, a phone fits, nothing is blocked by CSP', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('401') && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await page.getByRole('switch', { name: 'Тёмная тема' }).click()
  await openControl(page)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  for (const path of ['/', '/control/']) {
    await page.setViewportSize({ width: 360, height: 740 })
    await page.goto(path)
    await page.waitForTimeout(1500)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  }
  expect(errors).toEqual([])
})

test('every screen: nothing sticks out, the city and the buy button are both there', async ({ page }) => {
  // One visit for a page: every visit is a login, and logins are limited.
  for (const path of ['/', '/control/']) {
    await page.goto(path)
    for (const [width, height] of [[320, 640], [390, 844], [844, 390], [768, 1024], [1024, 768], [2560, 1440]] as const) {
      await page.setViewportSize({ width, height })
      await expect(page.getByRole('switch', { name: 'Тёмная тема' })).toBeInViewport({ ratio: 1 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} ${width}`).toBeLessThanOrEqual(width)
      if (path !== '/') continue
      await expect(page.locator('canvas').first()).toBeInViewport()
      await expect(page.getByRole('button', { name: 'Добавьте что-нибудь в корзину' })).toBeInViewport({ ratio: 1 })
    }
  }
})
