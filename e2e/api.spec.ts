import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test, type APIResponse } from '@playwright/test'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'

// The running city is asked for everything, and every answer must be exactly what the documentation promises.
const doc = JSON.parse(readFileSync('../web/public/docs/openapi.json', 'utf8'))
const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats.default(ajv)
ajv.addSchema({ $id: 'doc', components: doc.components })
const absolute = (x: unknown): unknown => JSON.parse(JSON.stringify(x).replaceAll('"#/components', '"doc#/components'))
function fits(schema: unknown, answer: unknown, what: string) {
  const check = ajv.compile(absolute(schema) as object)
  expect(check(answer), `${what}: ${ajv.errorsText(check.errors)}`).toBe(true)
}
/** The answer has this code, and the documentation knows both the code and the body. */
async function promised(answer: APIResponse, verb: string, path: string, code: number) {
  expect(answer.status(), `${verb} ${path}: ${await answer.text()}`).toBe(code)
  const r = doc.paths[path][verb].responses[code]
  expect(r, `${verb} ${path} may answer ${code}`).toBeTruthy()
  const body = await answer.json()
  fits((r.$ref ? doc.components.responses[r.$ref.split('/').pop()] : r).content['application/json'].schema, body, `${verb} ${path} ${code}`)
  return body
}
/** Listens until every kind of event has come, and compares each one with the documentation. */
async function listen(url: string, cookie: string, path: string, enough: string[]) {
  const answer = await fetch(url, { headers: { cookie }, signal: AbortSignal.timeout(30_000) })
  const seen = new Set<string>()
  let text = ''
  for await (const part of answer.body!.pipeThrough(new TextDecoderStream())) {
    text += part
    const events = text.split('\n\n')
    text = events.pop()!
    for (const event of events) {
      const [, name, data] = /^event: (\w+)\ndata: (.*)$/s.exec(event) ?? []
      if (!name) continue // a ping or the time before the next try
      const message = doc.paths[path].get['x-messages'].find((m: { name: string }) => m.name === name)
      expect(message, `${name} is described`).toBeTruthy()
      fits(message.schema, JSON.parse(data!), `${path} ${name}`)
      seen.add(name)
    }
    if (enough.every((name) => seen.has(name))) return
  }
}

test('the answers are what the documentation promises', async ({ playwright, baseURL }) => {
  const guest = await playwright.request.newContext({ baseURL })
  const buyer = await playwright.request.newContext({ baseURL })
  const cookies = async (who: typeof buyer) => (await who.storageState()).cookies.map((c) => `${c.name}=${c.value}`).join('; ')

  await promised(await buyer.post('/api/session'), 'post', '/api/session', 200)
  await promised(await guest.get('/api/shops'), 'get', '/api/shops', 200)
  await promised(await guest.get('/api/shops/1/products'), 'get', '/api/shops/{id}/products', 200)
  await promised(await guest.get('/api/shops/first/products'), 'get', '/api/shops/{id}/products', 404)
  await promised(await guest.get('/api/orders'), 'get', '/api/orders', 401)

  // The example of the documentation works as it is.
  const orders = '/api/orders'
  const body = { shopId: 1, address: 7, items: [{ productId: 101, quantity: 2 }] }
  const headers = { 'Idempotency-Key': randomUUID() }
  const heard = listen(`${baseURL}/api/live`, await cookies(buyer), '/api/live', ['city', 'order'])
  await expect.poll(async () => (await buyer.get('/api/health/orders')).status()).toBe(200)
  const { id } = await promised(await buyer.post(orders, { data: body, headers }), 'post', orders, 201)
  expect((await promised(await buyer.post(orders, { data: body, headers }), 'post', orders, 200)).id).toBe(id)
  expect((await promised(await buyer.post(orders, { data: { ...body, address: 8 }, headers }), 'post', orders, 409)).error.code).toBe('key_reused')
  await promised(await buyer.post(orders, { data: { ...body, items: [] }, headers: { 'Idempotency-Key': randomUUID() } }), 'post', orders, 422)
  await promised(await buyer.post(orders, { data: { ...body, gift: true }, headers }), 'post', orders, 400)
  await heard
  await promised(await buyer.get(orders), 'get', orders, 200)
  await promised(await buyer.get(`/api/orders/${id}/history`), 'get', '/api/orders/{id}/history', 200)
  await promised(await buyer.get(`/api/orders/${randomUUID()}/history`), 'get', '/api/orders/{id}/history', 404)
  const cancel = await buyer.post(`/api/orders/${id}/cancel`)
  await promised(cancel, 'post', '/api/orders/{id}/cancel', cancel.status() === 409 ? 409 : 200) // a courier may be quicker
  await promised(await buyer.post('/api/topup', { headers }), 'post', '/api/topup', 200)
  await promised(await buyer.post('/api/topup'), 'post', '/api/topup', 422)

  const control = '/api/control'
  await promised(await buyer.get(`${control}/state`), 'get', `${control}/state`, 401)
  await promised(await buyer.get(`${control}/live`), 'get', `${control}/live`, 401)
  await promised(await guest.post(`${control}/login`, { data: { password: 'guess' } }), 'post', `${control}/login`, 401)
  const operator = await playwright.request.newContext({ baseURL })
  await promised(await operator.post(`${control}/demo`), 'post', `${control}/demo`, 200)
  await promised(await operator.get(`${control}/state`), 'get', `${control}/state`, 200)
  await promised(await operator.get(`${control}/orders`), 'get', `${control}/orders`, 200)
  await promised(await operator.get(`${control}/orders/${id}/history`), 'get', `${control}/orders/{id}/history`, 200)
  await promised(await operator.post(`${control}/rush`), 'post', `${control}/rush`, 200)
  await listen(`${baseURL}${control}/live`, await cookies(operator), `${control}/live`, ['city', 'order'])
  await promised(await operator.post(`${control}/roads/142/close`), 'post', `${control}/roads/{id}/close`, 200)
  await promised(await operator.post(`${control}/roads/100500/close`), 'post', `${control}/roads/{id}/close`, 404)
  await promised(await operator.post(`${control}/break`, { data: {} }), 'post', `${control}/break`, 200)
  await promised(await operator.post(`${control}/break`, { data: { courierId: 100500 } }), 'post', `${control}/break`, 409)
  await promised(await operator.post(`${control}/outage`, { data: { mode: 'forever' } }), 'post', `${control}/outage`, 422)

  const health = '/api/health/{part}'
  for (const part of doc.paths[health].get.parameters[0].schema.enum) await promised(await guest.get(`/api/health/${part}`), 'get', health, 200)
  await promised(await guest.get('/api/health/passwords'), 'get', health, 404)
  await promised(await operator.post(`${control}/outage`, { data: { mode: 'refuse' } }), 'post', `${control}/outage`, 200)
  await promised(await guest.get('/api/health/payments'), 'get', health, 503)
  await expect.poll(async () => (await guest.get('/api/health/payments')).status(), { timeout: 40_000 }).toBe(200) // for the tests that follow
})

test('the page of the documentation becomes a buyer and orders', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'API', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'API Квартал' })).toBeVisible()
  const send = async (id: string, code: RegExp) => {
    const card = page.locator(id)
    await card.getByText('Спробувати').click()
    await card.getByRole('button', { name: 'Надіслати' }).click()
    await expect(card.getByText(code)).toBeVisible()
  }
  await send('#openSession', /^200 .* мс/)
  await send('#createOrder', /^201 .* мс/) // the key of the order goes in a header
  await send('#listOrders', /^200 .* мс/)
  await expect(page.locator('#createOrder pre').first()).toContainText('-b "kvartal=$COOKIE"')
  await expect(page.locator('#live').getByText('SSE')).toBeVisible()
})
