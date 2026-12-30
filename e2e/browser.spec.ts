import { expect, test as base, type Page } from '@playwright/test'

// Every test also checks that nothing fails quietly.
const test = base.extend<{ quiet: void }>({
  quiet: [async ({ context }, use) => {
    const problems: string[] = []
    context.on('weberror', (e) => problems.push(e.error().message))
    context.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && problems.push(m.text()))
    // A page that is left stops its downloads: that is not a failure.
    context.on('requestfailed', (r) => r.failure()?.errorText !== 'net::ERR_ABORTED' && problems.push(`failed: ${r.url()}`))
    context.on('request', (r) => !/^(blob|data):|^http:\/\/127\.0\.0\.1/.test(r.url()) && problems.push(`outside: ${r.url()}`))
    await use()
    expect(problems).toEqual([])
  }, { auto: true }],
})

async function buy(page: Page) {
  await page.getByLabel('Куди везти').selectOption({ index: 60 })
  await page.getByRole('button', { name: 'До кошика: Круассан' }).click()
  await page.getByRole('button', { name: /^Замовити за 150/ }).click()
}

async function openControl(page: Page) {
  await page.goto('control/')
  await page.getByRole('button', { name: 'Увійти без пароля' }).click()
  await expect(page.getByText('Служба платежів')).toBeVisible()
}

test('an order travels from the shop to the door and survives a reload', async ({ page }) => {
  await page.goto('')
  await expect(page.getByText('Працює у вашому браузері, без сервера')).toBeVisible()
  await expect(page.getByText(/У гаманці 5.000/)).toBeVisible()
  await buy(page)
  await expect(page.getByText(/4.850/)).toBeVisible()
  await page.reload() // the server is inside the page, but the order is saved
  await expect(page.getByRole('region', { name: 'Мої замовлення' }).getByText(/кур’єр/i)).toBeVisible()
  await expect(page.getByText(/^Доставлено:/)).toBeVisible({ timeout: 80_000 })
  await expect(page.getByText(/4.850/)).toBeVisible()
  await page.getByRole('button', { name: 'Повторити' }).click()
  await expect(page.getByRole('button', { name: /^Замовити за 150/ })).toBeEnabled()
})

test('two tabs show one city, also after the first one is closed', async ({ page, context }) => {
  await openControl(page)
  const shop = await context.newPage()
  await shop.goto('')
  await expect(shop.getByText(/У гаманці/)).toBeVisible()
  await page.getByRole('button', { name: /Відповіді губляться/ }).click()
  await expect(page.getByRole('button', { name: /Відповіді губляться.*ще/ })).toBeDisabled()
  await buy(shop)
  await expect(shop.getByText('Чекаємо на відповідь платіжної системи')).toBeVisible()
  const row = page.getByRole('row').filter({ hasText: /150\s₴/ }).filter({ hasText: 'чекає на оплату' })
  await expect(row.first()).toBeVisible()
  await expect(shop.getByText(/[Кк]ур’єр/).first()).toBeVisible({ timeout: 45_000 })
  await expect(shop.getByText(/4.850/)).toBeVisible() // charged once, although the answers were lost
  await expect(page.getByText('Гроші й товар сходяться')).toBeVisible({ timeout: 30_000 })
  await page.close() // it was running the city
  await expect(shop.getByText(/^Доставлено:/)).toBeVisible({ timeout: 80_000 })
})

test('a lost courier hands the parcel over, a closed bridge is closed', async ({ page }) => {
  test.setTimeout(150_000)
  await openControl(page)
  await page.getByRole('button', { name: 'Година пік' }).click()
  await page.getByRole('button', { name: 'Закрити рибний міст' }).click()
  await expect(page.getByText(/Рибний міст закрито/)).toBeVisible()
  await page.waitForTimeout(12_000) // couriers have to pick something up
  await expect(async () => {
    // Early in the day the one who gets lost may have nothing with him yet: then once more.
    await page.getByRole('button', { name: /Кур’єр зник/ }).click({ timeout: 25_000 })
    await expect(page.getByText(/не відповідає, при собі замовлення/).first()).toBeVisible({ timeout: 12_000 })
  }).toPass({ timeout: 70_000 })
  await expect(page.getByText(/передано іншому кур’єру/).first()).toBeVisible({ timeout: 45_000 })
  await expect(page.getByText('Гроші й товар сходяться')).toBeVisible({ timeout: 30_000 })
})

test('in a rush a courier takes several orders, and the buyer is told about it', async ({ page, context }) => {
  test.setTimeout(150_000)
  await openControl(page)
  const rush = page.getByRole('button', { name: 'Година пік' })
  await rush.click()
  const shop = await context.newPage()
  await shop.goto('')
  await shop.getByLabel('Куди везти').selectOption({ index: 5 })
  // While somebody is free, he takes the order alone. So orders go on until everybody is busy.
  await expect(async () => {
    if (await rush.isEnabled()) await rush.click()
    await shop.getByRole('button', { name: /^До кошика/ }).first().click()
    await shop.getByRole('button', { name: /^Замовити/ }).click()
    await expect(shop.getByRole('button', { name: 'Додайте щось до кошика' })).toBeVisible()
    await expect(shop.getByText(/буде за \d+ с\. Дорогою завезе ще/).first()).toBeVisible({ timeout: 6000 })
  }).toPass({ timeout: 100_000 })
  await expect(page.getByText(/З них дорогою з іншим замовленням\s*[1-9]/)).toBeVisible({ timeout: 30_000 })
})

test('the steps of docs/guide.json work', async ({ page }) => {
  test.setTimeout(150_000)
  await page.goto('')
  await page.getByLabel('Куди везти').selectOption({ index: 5 })
  await page.getByRole('button', { name: /^До кошика/ }).first().click()
  await page.getByRole('button', { name: /^Замовити/ }).click()
  await expect(page.getByText(/До крамниці їде кур’єр/)).toBeVisible()
  await page.getByRole('link', { name: 'Пульт' }).click()
  await page.getByRole('button', { name: 'Увійти без пароля' }).click()
  await page.getByRole('button', { name: 'Година пік' }).click()
  await expect(page.getByText(/З них дорогою з іншим замовленням\s*[1-9]/)).toBeVisible({ timeout: 40_000 })
  await page.getByRole('button', { name: /Кур’єр зник/ }).click()
  await expect(page.getByText(/передано іншому кур’єру/).first()).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /Відповіді губляться/ }).click()
  await expect(page.getByText('Тривають платежі, скоро зійдеться')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Гроші й товар сходяться')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Закрити рибний міст' }).click()
  await expect(page.getByText(/Рибний міст закрито/)).toBeVisible()
})

test('works inside a frame, and an unknown address opens the shop', async ({ page }) => {
  await page.goto('/frame')
  const frame = page.frameLocator('iframe')
  await expect(frame.getByText(/У гаманці/)).toBeVisible()
  await expect(frame.getByText(/У дорозі \d+ із 24/)).toBeVisible()
  await frame.getByRole('link', { name: 'Пульт' }).click()
  await expect(frame.getByRole('button', { name: 'Увійти без пароля' })).toBeVisible()
  await expect(frame.getByRole('link', { name: 'Усі проєкти' })).toHaveAttribute('target', '_top')
  await page.goto('some/old/link')
  await expect(page.getByText(/У гаманці/)).toBeVisible()
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every screen fits, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    for (const path of ['', 'control/']) {
      await (path ? openControl(page) : page.goto(''))
      for (const [width, height] of [[320, 640], [390, 844], [844, 390], [768, 1024], [1280, 800]] as const) {
        await page.setViewportSize({ width, height })
        await expect(page.getByRole('switch', { name: 'Темна тема' })).toBeInViewport({ ratio: 1 })
        await expect(page.getByRole('link', { name: 'Усі проєкти' })).toBeInViewport({ ratio: 1 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} ${width}`).toBeLessThanOrEqual(width)
        if (path) continue
        await expect(page.locator('canvas').first()).toBeInViewport()
        await expect(page.getByRole('button', { name: 'Додайте щось до кошика' })).toBeInViewport({ ratio: 1 })
        await page.waitForTimeout(300)
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/shop-${colorScheme}-${width}.png` })
      }
      if (process.env.SHOTS && path)
        for (const [width, height] of [[320, 640], [390, 844], [1280, 800]] as const) {
          await page.setViewportSize({ width, height })
          await page.waitForTimeout(1500)
          await page.screenshot({ path: `${process.env.SHOTS}/control-${colorScheme}-${width}.png`, fullPage: true })
        }
    }
  })
}

test('the description of the API is published too, and says that there is no server here', async ({ page }) => {
  await page.goto('')
  await page.getByRole('link', { name: 'API', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'API Квартал' })).toBeVisible()
  await expect(page.locator('article')).not.toHaveCount(0)
  await expect(page.getByText('Адреса: http://localhost:8095')).toBeVisible()
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}`).toBeLessThanOrEqual(width)
  }
})
