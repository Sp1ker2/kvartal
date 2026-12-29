import { expect, test as base, type Page } from '@playwright/test'

// Every test also checks that nothing fails quietly.
const test = base.extend<{ quiet: void }>({
  quiet: [async ({ context }, use) => {
    const problems: string[] = []
    context.on('weberror', (e) => problems.push(e.error().message))
    context.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && problems.push(m.text()))
    context.on('requestfailed', (r) => problems.push(`failed: ${r.url()}`))
    context.on('request', (r) => !/^(blob|data):|^http:\/\/127\.0\.0\.1/.test(r.url()) && problems.push(`outside: ${r.url()}`))
    await use()
    expect(problems).toEqual([])
  }, { auto: true }],
})

async function buy(page: Page) {
  await page.getByLabel('Куда везти').selectOption({ index: 60 })
  await page.getByRole('button', { name: 'В корзину: Круассан' }).click()
  await page.getByRole('button', { name: /^Заказать за 150/ }).click()
}

async function openControl(page: Page) {
  await page.goto('control/')
  await page.getByRole('button', { name: 'Войти без пароля' }).click()
  await expect(page.getByText('Служба платежей')).toBeVisible()
}

test('an order travels from the shop to the door and survives a reload', async ({ page }) => {
  await page.goto('')
  await expect(page.getByText('Работает в вашем браузере, без сервера')).toBeVisible()
  await expect(page.getByText(/В кошельке 5.000/)).toBeVisible()
  await buy(page)
  await expect(page.getByText(/4.850/)).toBeVisible()
  await page.reload() // the server is inside the page, but the order is saved
  await expect(page.getByRole('region', { name: 'Мои заказы' }).getByText(/курьер/i)).toBeVisible()
  await expect(page.getByText(/^Доставлен:/)).toBeVisible({ timeout: 80_000 })
  await expect(page.getByText(/4.850/)).toBeVisible()
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByRole('button', { name: /^Заказать за 150/ })).toBeEnabled()
})

test('two tabs show one city, also after the first one is closed', async ({ page, context }) => {
  await openControl(page)
  const shop = await context.newPage()
  await shop.goto('')
  await expect(shop.getByText(/В кошельке/)).toBeVisible()
  await page.getByRole('button', { name: /Ответы теряются/ }).click()
  await expect(page.getByRole('button', { name: /Ответы теряются.*ещё/ })).toBeDisabled()
  await buy(shop)
  await expect(shop.getByText('Ждём ответа платёжной системы')).toBeVisible()
  const row = page.getByRole('row').filter({ hasText: /150\s₴/ }).filter({ hasText: 'ждёт оплаты' })
  await expect(row.first()).toBeVisible()
  await expect(shop.getByText(/Курьер|едет курьер/).first()).toBeVisible({ timeout: 45_000 })
  await expect(shop.getByText(/4.850/)).toBeVisible() // charged once, although the answers were lost
  await expect(page.getByText('Деньги и товар сходятся')).toBeVisible({ timeout: 30_000 })
  await page.close() // it was running the city
  await expect(shop.getByText(/^Доставлен:/)).toBeVisible({ timeout: 80_000 })
})

test('a lost courier hands the parcel over, a closed bridge is closed', async ({ page }) => {
  await openControl(page)
  await page.getByRole('button', { name: 'Час пик' }).click()
  await page.getByRole('button', { name: 'Закрыть рыбный мост' }).click()
  await expect(page.getByText(/Рыбный мост закрыт/)).toBeVisible()
  await page.waitForTimeout(12_000) // couriers have to pick something up
  await page.getByRole('button', { name: /Курьер пропал/ }).click()
  await expect(page.getByText(/не отвечает, при себе заказ/)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(/передан другому курьеру/)).toBeVisible({ timeout: 45_000 })
  await expect(page.getByText('Деньги и товар сходятся')).toBeVisible({ timeout: 30_000 })
})

test('in a rush a courier takes several orders, and the buyer is told about it', async ({ page, context }) => {
  await openControl(page)
  await page.getByRole('button', { name: 'Час пик' }).click()
  await page.waitForTimeout(8000) // until nobody is free
  const shop = await context.newPage()
  await shop.goto('')
  await shop.getByLabel('Куда везти').selectOption({ index: 5 })
  for (let i = 0; i < 3; i++) {
    await shop.getByRole('button', { name: /^В корзину/ }).first().click()
    await shop.getByRole('button', { name: /^Заказать/ }).click()
    await expect(shop.getByRole('button', { name: 'Добавьте что-нибудь в корзину' })).toBeVisible()
  }
  await expect(shop.getByText(/будет через \d+ с\. По пути завезёт ещё/).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/Из них по пути с другим заказом\s*[1-9]/)).toBeVisible({ timeout: 30_000 })
})

test('the steps of docs/guide.json work', async ({ page }) => {
  test.setTimeout(150_000)
  await page.goto('')
  await page.getByLabel('Куда везти').selectOption({ index: 5 })
  await page.getByRole('button', { name: /^В корзину/ }).first().click()
  await page.getByRole('button', { name: /^Заказать/ }).click()
  await expect(page.getByText(/К лавке едет курьер/)).toBeVisible()
  await page.getByRole('link', { name: 'Пульт' }).click()
  await page.getByRole('button', { name: 'Войти без пароля' }).click()
  await page.getByRole('button', { name: 'Час пик' }).click()
  await expect(page.getByText(/Из них по пути с другим заказом\s*[1-9]/)).toBeVisible({ timeout: 40_000 })
  await page.getByRole('button', { name: /Курьер пропал/ }).click()
  await expect(page.getByText(/передан другому курьеру/).first()).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /Ответы теряются/ }).click()
  await expect(page.getByText('Идут платежи, скоро сойдётся')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Деньги и товар сходятся')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Закрыть рыбный мост' }).click()
  await expect(page.getByText(/Рыбный мост закрыт/)).toBeVisible()
})

test('works inside a frame, and an unknown address opens the shop', async ({ page }) => {
  await page.goto('/frame')
  const frame = page.frameLocator('iframe')
  await expect(frame.getByText(/В кошельке/)).toBeVisible()
  await expect(frame.getByText(/В пути \d+ из 24/)).toBeVisible()
  await frame.getByRole('link', { name: 'Пульт' }).click()
  await expect(frame.getByRole('button', { name: 'Войти без пароля' })).toBeVisible()
  await expect(frame.getByRole('link', { name: 'Все проекты' })).toHaveAttribute('target', '_top')
  await page.goto('some/old/link')
  await expect(page.getByText(/В кошельке/)).toBeVisible()
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every screen fits, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    for (const path of ['', 'control/']) {
      await (path ? openControl(page) : page.goto(''))
      for (const [width, height] of [[320, 640], [390, 844], [844, 390], [768, 1024], [1280, 800]] as const) {
        await page.setViewportSize({ width, height })
        await expect(page.getByRole('switch', { name: 'Тёмная тема' })).toBeInViewport({ ratio: 1 })
        await expect(page.getByRole('link', { name: 'Все проекты' })).toBeInViewport({ ratio: 1 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} ${width}`).toBeLessThanOrEqual(width)
        if (path) continue
        await expect(page.locator('canvas').first()).toBeInViewport()
        await expect(page.getByRole('button', { name: 'Добавьте что-нибудь в корзину' })).toBeInViewport({ ratio: 1 })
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
