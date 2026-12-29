import { expect, test, type Page } from '@playwright/test'

async function buy(page: Page) {
  await page.goto('/')
  await page.getByLabel('Куди везти').selectOption({ index: 60 })
  await page.getByRole('button', { name: 'До кошика: Круассан' }).click()
  await page.getByRole('button', { name: /^Замовити за 150/ }).click()
}

async function openControl(page: Page) {
  await page.goto('/control/')
  await page.getByRole('button', { name: 'Увійти без пароля' }).click()
  await expect(page.getByText('Служба платежів')).toBeVisible()
}

test('an order travels from the shop to the door', async ({ page }) => {
  await buy(page)
  const mine = page.getByRole('region', { name: 'Мої замовлення' })
  await expect(mine.getByText(/кур’єр/i)).toBeVisible()
  await expect(page.getByText(/4.850/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Минулі замовлення' }).getByText(/^Доставлено:/)).toBeVisible({ timeout: 80_000 })
  await page.reload()
  await expect(page.getByText(/^Доставлено:/)).toBeVisible()
  await page.getByRole('button', { name: 'Повторити' }).click()
  await expect(page.getByRole('button', { name: /^Замовити за 150/ })).toBeEnabled()
})

test('an order survives a payment outage and the sums agree', async ({ page, context }) => {
  await openControl(page)
  await page.getByRole('button', { name: 'Відповіді губляться' }).click()
  await expect(page.getByRole('button', { name: /Відповіді губляться.*ще/ })).toBeDisabled()
  const shop = await context.newPage()
  await buy(shop)
  await expect(shop.getByText('Чекаємо на відповідь платіжної системи')).toBeVisible()
  await expect(shop.getByText(/[Кк]ур’єр/).first()).toBeVisible({ timeout: 45_000 })
  await expect(shop.getByText(/4.850/)).toBeVisible() // charged once, although the answers were lost
  await expect(page.getByText('Гроші й товар сходяться')).toBeVisible({ timeout: 30_000 })
})

test('a lost courier hands the parcel over', async ({ page }) => {
  test.setTimeout(150_000)
  await openControl(page)
  await page.getByRole('button', { name: 'Година пік' }).click()
  await page.waitForTimeout(12_000) // couriers have to pick something up
  await expect(async () => {
    // Early in the day the one who gets lost may have nothing with him yet: then once more.
    await page.getByRole('button', { name: /Кур’єр зник/ }).click({ timeout: 25_000 })
    await expect(page.getByText(/не відповідає, при собі замовлення/).first()).toBeVisible({ timeout: 12_000 })
  }).toPass({ timeout: 70_000 })
  await expect(page.getByText(/передано іншому кур’єру/).first()).toBeVisible({ timeout: 45_000 })
})

test('a buyer cannot open the control panel data', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText(/У гаманці 5/)).toBeVisible()
  for (const path of ['state', 'orders']) expect((await page.request.get(`/api/control/${path}`)).status()).toBe(401)
})

test('the theme is shared, a phone fits, nothing is blocked by CSP', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('401') && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await page.getByRole('switch', { name: 'Темна тема' }).click()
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
      await expect(page.getByRole('switch', { name: 'Темна тема' })).toBeInViewport({ ratio: 1 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} ${width}`).toBeLessThanOrEqual(width)
      if (path !== '/') continue
      await expect(page.locator('canvas').first()).toBeInViewport()
      await expect(page.getByRole('button', { name: 'Додайте щось до кошика' })).toBeInViewport({ ratio: 1 })
    }
  }
})
