import { type Browser, expect, type Page, test } from '@playwright/test'

const shot = (page: Page, name: string) => page.screenshot({ path: `shots/${name}.png`, fullPage: true })

/** A phone of its own, with its own storage. */
async function phone(browser: Browser, who: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await page.goto('/')
  await page.getByLabel('Email').fill(`${who}@example.com`)
  await page.getByLabel('Password').fill('demo-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('status')).toHaveText('Everything is sent.')
  return page
}

const unlock = async (page: Page) => {
  await page.getByLabel('Password').fill('demo-password')
  await page.getByRole('button', { name: 'Unlock' }).click()
}

/** Saves, and waits until it is written down. Before that the page still says that everything is sent. */
const save = async (page: Page) => {
  const button = page.getByRole('button', { name: 'Save' })
  await button.click()
  await expect(button).toHaveCount(0)
}

const edit = async (page: Page, title: string, field: string, value: string) => {
  await page.getByRole('button', { name: title }).click()
  await page.getByLabel(field).fill(value)
  await save(page)
}

test('it opens and works without internet, and sends everything later', async ({ browser }) => {
  const page = await phone(browser, 'amina')
  await expect(page.locator('.visits li')).toHaveCount(3)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.context().setOffline(true)
  await page.reload()
  await expect(page.getByText('This works without internet.')).toBeVisible()
  await page.getByLabel('Password').fill('not this one')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(page.getByRole('alert')).toHaveText('That is not the password for this device.')
  await unlock(page)
  await expect(page.locator('.visits li')).toHaveCount(3)

  await page.getByRole('button', { name: 'New visit' }).click()
  await page.getByLabel('Title').fill('Fence repair')
  await page.getByLabel('Place').fill('Narok')
  await shot(page, 'new-visit')
  await save(page)
  await expect(page.getByRole('status')).toHaveText('No connection. 1 change is saved on this device, and will be sent later.')
  await shot(page, 'offline')
  await page.reload() // the phone is switched off and on
  await unlock(page)
  await expect(page.getByRole('button', { name: /Fence repair.*not sent yet/ })).toBeVisible()

  await page.context().setOffline(false)
  await expect(page.getByRole('status')).toHaveText('Everything is sent.')
  const other = await phone(browser, 'brian')
  await expect(other.getByRole('button', { name: /Fence repair/ })).toBeVisible()
})

test('two people change the same visit, and one of them decides', async ({ browser }) => {
  const [amina, brian] = [await phone(browser, 'amina'), await phone(browser, 'brian')]
  await brian.context().setOffline(true)
  await edit(brian, 'Borehole pump check', 'Notes', 'The seal is worn. Order a new one.')
  await edit(brian, 'Borehole pump check', 'Place', 'Kitengela, plot 9')
  await edit(amina, 'Borehole pump check', 'Notes', 'Pump runs well after cleaning.')
  await expect(amina.getByRole('status')).toHaveText('Everything is sent.')

  await brian.context().setOffline(false)
  await brian.getByRole('button', { name: /Borehole pump check.*needs a decision/ }).click()
  await expect(brian.getByText('You and Amina both changed this visit.')).toBeVisible()
  await expect(brian.getByText('Pump runs well after cleaning.')).toBeVisible()
  await shot(brian, 'conflict')
  await expect(brian.getByRole('button', { name: 'Save' })).toBeDisabled()
  await brian.getByLabel('Both, one under the other').check()
  await save(brian)
  await expect(brian.getByRole('status')).toHaveText('Everything is sent.')

  await amina.evaluate(() => window.dispatchEvent(new Event('online')))
  await amina.getByRole('button', { name: /Borehole pump check.*plot 9/ }).click()
  await expect(amina.getByLabel('Notes')).toHaveValue('Pump runs well after cleaning.\n\nThe seal is worn. Order a new one.')
})

test('nothing readable is left on the device', async ({ browser }) => {
  const page = await phone(browser, 'amina')
  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => { const r = indexedDB.open('field-sync'); r.onsuccess = () => resolve(r.result) })
    const all = await new Promise<{ data: ArrayBuffer }[]>((resolve) => { const r = db.transaction('items').objectStore('items').getAll(); r.onsuccess = () => resolve(r.result) })
    db.close()
    const kept = await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map((r) => r.url)))
    return { items: all.length, text: all.map((i) => new TextDecoder('latin1').decode(i.data)).join(), kept: kept.flat() }
  })
  expect(stored.items).toBeGreaterThan(3)
  expect(stored.text).not.toContain('Borehole')
  expect(stored.kept.filter((url) => url.includes('/api/'))).toEqual([])

  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.locator('.menu .danger').click()
  await expect(page.getByLabel('Email')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Email')).toBeVisible()
})

test('a second tab does not open the visits', async ({ browser }) => {
  const page = await phone(browser, 'amina')
  const tab = await page.context().newPage()
  await tab.goto('/')
  await expect(tab.getByText('The app is open in another tab.')).toBeVisible()
})
