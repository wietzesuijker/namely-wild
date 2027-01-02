import { expect, type Locator } from '@playwright/test';
import { common, decide, downloaded, downloadPack, german, ground, hoverfly, json, named, nameIt, observation, openPack, save, saved, SETTLED_MS, signIn, startPack, test } from './inaturalist';

test('names a whole feed with no connection, then sends it', async ({ page, context, inat }) => {
  await signIn(page);
  await downloadPack(page);
  await openPack(page);
  await context.setOffline(true);

  await decide(page, 'agree');
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await nameIt(page, 'drone');
  await page.getByTestId('keep').click();
  await expect(page.getByText('3 of 4', { exact: true })).toBeVisible();
  await nameIt(page, 'germanica');
  await expect(page.getByText('4 of 4', { exact: true })).toBeVisible();
  await decide(page, 'pass');
  await expect(page.getByText('You looked at 4')).toBeVisible();
  await page.getByTestId('to-outbox').click();
  await expect(page.getByTestId('decision-pending')).toHaveCount(4);
  await expect(page.getByTestId('waiting')).toContainText('You are offline. Your 4 names stay on this phone.');
  expect(inat.identified).toEqual([]);

  await context.setOffline(false);
  await page.getByTestId('send').click();
  await expect(page.getByTestId('outcome')).toHaveText('4 sent.', { timeout: SETTLED_MS });
  expect(inat.identified.map((i) => i.taxon_id).sort()).toEqual([german.id, hoverfly.id, german.id].sort());
  expect(inat.reviewed).toEqual([inat.observations[3]!.uuid]);
});

test('opens and shows photos with no connection after a reload', { tag: '@offline' }, async ({ page, context }) => {
  await downloadPack(page);
  await page.waitForFunction(async () => {
    const shell = await caches.open('shell');
    return navigator.serviceWorker.controller && (await shell.keys()).some((r) => r.url.includes('/_expo/static/'));
  });
  await context.setOffline(true);
  // The stand-in for the photo server would still answer.
  await context.route(/inaturalist-open-data|static\.inaturalist/, (route) => route.abort());
  await page.reload();
  await openPack(page);
  const choices = page.locator('[data-testid^=choice-]');
  await expect(choices).not.toHaveCount(0);
  const shown = (photos: Locator) => expect.poll(() =>
    photos.evaluateAll((all) => all.length > 0 && all.every((i) => (i as HTMLImageElement).naturalWidth === 800))).toBe(true);
  await shown(page.getByTestId('photo').locator('img'));
  await shown(choices.locator('img'));
});

// "Yellowjacket" is about as wide as "Woodpecker" and "Honeysuckle".
test('a small phone keeps each word of a name in one piece', async ({ page, inat }) => {
  inat.rare = [...inat.rare, { ...inat.rare[0]!, id: 14, name: 'Vespula rara14', preferred_common_name: 'Rare Yellowjacket 14' }];
  await page.setViewportSize({ width: 360, height: 760 });
  await downloadPack(page);
  await openPack(page);
  const names = page.getByTestId(/^choice-/);
  // From six on, the photos go beside the names.
  await expect(names).toHaveCount(6);
  const broken = await names.evaluateAll((all) => all.flatMap((choice) => {
    const text = document.createTreeWalker(choice, NodeFilter.SHOW_TEXT).nextNode()!;
    return [...text.textContent!.matchAll(/\S+/g)].filter(({ 0: word, index }) => {
      const range = document.createRange();
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      return new Set([...range.getClientRects()].map((r) => r.top)).size > 1;
    }).map(([word]) => word);
  }));
  expect(broken).toEqual([]);
});

// Fonts set out first and photos once those are in. Either can set out before the service worker is there and arrive after it.
for (const [kind, worker] of [['font', 700], ['photo', 3_500]] as const)
  test(`one visit on a slow line keeps every ${kind} for later`, { tag: '@offline' }, async ({ page, context }) => {
    const files = new Set<string>();
    const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
    await context.route(/sw\.js$/, async (route) => { await later(worker); await route.continue(); });
    await context.route(/namely-wild\/.*\.(ttf|webp)/, async (route) => {
      const first = !files.has(route.request().url());
      files.add(route.request().url());
      if (first) await later(2_500);
      await route.continue();
    });
    await page.goto('./');
    const kept = () => page.evaluate(async () => (await (await caches.open('shell')).keys()).map((r) => r.url));
    await expect.poll(async () => (await kept()).some((url) => url.includes('/_expo/static/')), { timeout: 15_000 }).toBe(true);
    for (const type of ['.ttf', '.webp']) await expect.poll(() => [...files].some((url) => url.includes(type))).toBe(true);
    await expect.poll(async () => { const urls = await kept(); return [...files].filter((url) => !urls.includes(url)); }, { timeout: 15_000 }).toEqual([]);
  });

test('a photo that cannot be had is not asked for over and over, and the others are still kept', { tag: '@offline' }, async ({ page, context }) => {
  const asked = new Map<string, number>();
  const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
  await context.route(/sw\.js$/, async (route) => { await later(1_500); await route.continue(); });
  await context.route(/namely-wild\/.*\.webp/, async (route) => {
    const url = route.request().url();
    const first = !asked.has(url);
    asked.set(url, (asked.get(url) ?? 0) + 1);
    if (url === [...asked.keys()][0]) return route.fulfill({ status: 404 });
    if (first) await later(2_500);
    return route.continue();
  });
  await page.goto('./');
  const missing = () => page.evaluate(async (urls) => {
    const shell = await caches.open('shell');
    const kept = (await shell.keys()).map((r) => r.url);
    return urls.filter((url) => !kept.includes(url));
  }, [...asked.keys()]);
  await expect.poll(() => asked.size, { timeout: 15_000 }).toBeGreaterThan(1);
  const gone = [...asked.keys()][0]!;
  await expect.poll(missing, { timeout: 15_000 }).toEqual([gone]);
  await page.waitForTimeout(2_000);
  expect(asked.get(gone)).toBeLessThan(10);
});

test('an error answer is not kept as a photo', async ({ page, context }) => {
  let down = true;
  // Photos without an open licence may be shown but not read. Playwright allows all sites unless told otherwise.
  const headers = { 'Access-Control-Allow-Origin': 'https://www.inaturalist.org' };
  await context.route(/photos\/10\//, (route) => route.fulfill(down
    ? { status: 503, headers, contentType: 'text/html', body: 'busy' }
    : { headers, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"/>' }));
  await startPack(page);
  await expect(page.getByRole('button', { name: 'Finish the download' })).toBeVisible({ timeout: SETTLED_MS });
  await expect(page.getByText(/not all saved on this phone yet$/)).toBeVisible();

  down = false;
  await page.getByRole('button', { name: 'Finish the download' }).click();
  await downloaded(page);
});

test('hides the existing name until you give yours', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await expect(page.getByTestId('names-hidden')).toBeVisible();
  await page.getByTestId('next').click();
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await expect(page.getByTestId('names-hidden')).toBeVisible();
  await expect(page.getByText('Yellowjacket').filter({ visible: true })).toHaveCount(0);

  await nameIt(page, 'vulgaris');
  await expect(page.getByText('You see it differently')).toBeVisible();
  for (const t of [common, german])
    await expect(page.getByText(t.preferred_common_name, { exact: true }).filter({ visible: true })).toHaveCount(1);
  await page.getByTestId('keep').click();
  await expect(page.getByText('3 of 4', { exact: true })).toBeVisible();
  await expect(page.getByTestId('names-hidden')).toBeVisible();

  await page.goto('./manifest.json');
  expect((await saved(page)).exec('SELECT agreement FROM blind_pick')[0]?.values).toEqual([['different']]);
});

test('offers no way to take over the first name before a pick, in old feeds too', async ({ page }) => {
  await downloadPack(page);
  await page.goto('./manifest.json');
  const db = await saved(page);
  db.exec('UPDATE pack SET blind = 0');
  await save(page, db);
  await page.goto('./');
  await openPack(page);
  await page.waitForTimeout(500);
  for (const at of ['1 of 4', '2 of 4']) {
    await expect(page.getByText(at, { exact: true })).toBeVisible();
    await expect(page.getByTestId('names-hidden')).toBeVisible();
    await expect(page.getByText(/agree/i)).toHaveCount(0);
    for (const key of ['a', 'Enter', ' ']) await page.keyboard.press(key);
    await expect(page.getByText(at, { exact: true })).toBeVisible();
    await page.keyboard.press('ArrowRight');
  }
  await page.goto('./outbox');
  await expect(page.getByText('Nothing here yet')).toBeVisible();
});

// iPhone Safari sends no click for a tap during which a new button appears, and Playwright has no such rule.
test('species that arrive during a tap wait until it is over', async ({ page }) => {
  let answer = () => {};
  const held = new Promise<void>((done) => { answer = done; });
  // The last thing that the species wait for, a photo of the one without any.
  await page.route('**/v2/taxa/*', async (route) => {
    await held;
    await route.fallback();
  });
  const asked = page.waitForRequest('**/v2/taxa/*', { timeout: SETTLED_MS });
  await startPack(page);
  await openPack(page);
  await asked;
  const touch = (type: string) => page.evaluate((t) => window.dispatchEvent(new Event(t)), type);
  const choices = page.getByTestId(/^choice-/);

  await touch('touchstart');
  answer();
  await page.waitForTimeout(600);
  expect(await choices.count()).toBe(0);
  await touch('click');
  await expect(choices).toHaveCount(5);
});

test('offers the species near a record by photo, and none when they are too few to hide the first name', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await expect(page.getByText(/^Seen within \d+ km$/)).toBeVisible();
  await expect(page.getByTestId(/^choice-/)).toHaveCount(5);
  await expect(page.getByTestId('name-it')).toHaveText('Another name');
  await page.waitForTimeout(500);
  await page.getByTestId(`choice-${german.id}`).click();
  await expect(page.getByText(`Last photo: ${german.preferred_common_name}. The first name says the same.`)).toBeVisible();
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await expect(page.getByTestId('name-it')).toHaveText('Search any name');
  await expect(page.getByTestId(/^choice-/)).toHaveCount(0);
  await expect(page.getByText(/^Seen within/)).toHaveCount(0);
});

test('a choice that differs shows both names and where the first one came from, before anything is kept', async ({ page, inat }) => {
  inat.observations[0]!.identifications = [{ ...named('observer1', german, 1), vision: true }];
  await downloadPack(page);
  await openPack(page);
  await page.waitForTimeout(500);
  await page.keyboard.press('2');
  await expect(page.getByText('You see it differently')).toBeVisible();
  await expect(page.getByTestId('keep')).toHaveText(`Keep ${common.preferred_common_name}`);
  await expect(page.getByText("The photographer chose this from iNaturalist's image suggestion.")).toBeVisible();
  await page.goBack();
  await expect(page.getByText('1 of 4', { exact: true })).toBeVisible();
  // Safari on an iPhone reads each text node on its own.
  expect(await page.getByText('1 of 4', { exact: true }).evaluate((e) => e.childNodes.length)).toBe(1);
  await page.goto('./outbox');
  await expect(page.getByText('Nothing here yet')).toBeVisible();
});

test('records that come after the last answer wait for a tap', async ({ page, context, inat }) => {
  await downloadPack(page);
  await page.goto('./manifest.json');
  const db = await saved(page);
  db.exec('UPDATE pack SET exhausted = 0');
  await save(page, db);
  let down = true;
  await context.route(/\/v2\/observations\?/, (route) => (down ? route.abort() : route.fallback()));
  await page.goto('./');
  await openPack(page);
  for (const at of ['2 of 4', '3 of 4', '4 of 4']) {
    await decide(page, 'pass');
    await expect(page.getByText(at, { exact: true })).toBeVisible();
  }
  await decide(page, 'pass');
  await expect(page.getByTestId('feed-end')).toBeVisible();
  inat.observations.push(observation(5, hoverfly));
  down = false;
  await page.getByTestId('more').click();
  await expect(page.getByText('1 more photo is here')).toBeVisible({ timeout: SETTLED_MS });
  await expect(page.getByTestId('feed-end')).toBeVisible();
  await page.getByTestId('continue').click();
  await expect(page.getByText('5 of 5', { exact: true })).toBeVisible();
  await expect(page.getByTestId('names-hidden')).toBeVisible();
});

test('a name given after the existing one was shown is not counted as given blind', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await decide(page, 'pass');
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await page.getByLabel('Previous record').click();
  await nameIt(page, 'vulgaris');
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await page.goto('./manifest.json');
  expect((await saved(page)).exec('SELECT agreement FROM blind_pick')).toEqual([]);
});

test('undo brings back the observation', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await decide(page, 'agree');
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await page.getByTestId('undo').click();
  await expect(page.getByText('1 of 4', { exact: true })).toBeVisible();
  await page.goto('./outbox');
  await expect(page.getByText('Nothing here yet')).toBeVisible();
});

test('searches all of iNaturalist for a name the pack lacks', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await page.getByTestId('name-it').click();
  await page.getByTestId('name-search').fill('zzz');
  await expect(page.getByText('No name on this phone matches.')).toBeVisible();
  const search = /\/v2\/taxa\/autocomplete/;
  await page.route(search, (route) => route.abort());
  await page.getByTestId('search-all').click();
  await expect(page.getByText(/iNaturalist did not answer/)).toBeVisible();
  await page.unroute(search);
  await page.getByTestId('search-all').click();
  await expect(page.getByTestId('result-0')).toContainText(hoverfly.preferred_common_name);
  await expect(page.getByText(/iNaturalist did not answer/)).toHaveCount(0);
  await expect(page.getByTestId(/^result-/).filter({ hasText: common.name })).toHaveCount(0);
});

test('a double tap decides one observation', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await page.waitForTimeout(500);
  await page.getByTestId(`choice-${german.id}`).dblclick();
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await page.goto('./outbox');
  await expect(page.getByTestId('decision-pending')).toHaveCount(1);
});

test('a tap counts when the phone is too busy to run its timers', async ({ page }) => {
  await downloadPack(page);
  await page.evaluate(() => {
    const { setTimeout } = window;
    window.setTimeout = ((run: TimerHandler, ms = 0, ...rest: unknown[]) =>
      setTimeout(run, ms >= 300 ? ms + 20_000 : ms, ...rest)) as typeof window.setTimeout;
  });
  await openPack(page);
  await decide(page, 'pass');
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
});

test('a second tap that a busy phone hears of late does not decide the next record', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await page.evaluate(() => {
    const seen = new MutationObserver(() => {
      if (!document.body.innerText.includes('2 of 4')) return;
      seen.disconnect();
      const tap = new MouseEvent('click', { bubbles: true });
      setTimeout(() => [...document.querySelectorAll('[data-testid="pass"]')].at(-1)?.dispatchEvent(tap), 700);
    });
    seen.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await decide(page, 'pass');
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await page.waitForTimeout(1_200);
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
});

test('undo brings back an earlier name and its comment', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await page.getByTestId('name-it').click();
  await page.getByTestId('add-comment').click();
  await page.getByTestId('comment').fill('Dots on the face');
  await page.getByTestId('name-search').fill('vulgaris');
  await page.getByTestId('result-0').click();
  await page.getByTestId('keep').click();
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await page.getByLabel('Previous record').click();
  await expect(page.getByText('1 of 4', { exact: true })).toBeVisible();
  await decide(page, 'agree');
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await page.getByTestId('undo').click();
  await expect(page.getByText('1 of 4', { exact: true })).toBeVisible();
  await page.goto('./outbox');
  await page.getByTestId('decision-pending').click();
  await expect(page.getByText(`You said ${common.preferred_common_name}`)).toBeVisible();
  await expect(page.getByText('Dots on the face')).toBeVisible();
});

test('looking at the photos keeps what was typed', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await page.getByTestId('name-it').click();
  await page.getByTestId('name-search').fill('vulg');
  await page.getByTestId('look').click();
  await expect(page).toHaveURL(/photos/);
  await page.goBack();
  await expect(page.getByTestId('name-search')).toHaveValue('vulg');
});

test('compares a species with the photo while offline, then names it', async ({ page, context, inat }) => {
  await downloadPack(page);
  await context.setOffline(true);
  await openPack(page);
  await page.getByTestId('name-it').click();
  await page.getByTestId('name-search').fill('common');
  await expect(page.getByTestId('result-1')).toBeVisible();
  await expect(page.getByTestId(/^compare-/)).toHaveCount(1);
  await page.getByRole('button', { name: 'Compare with Common Yellowjacket' }).click();
  for (const file of ['10/large', '505/medium'])
    await expect.poll(() => page.locator(`img[src*="/${file}."]:visible`).evaluateAll((all) => all.map((i) => (i as HTMLImageElement).naturalWidth))).toEqual([800]);
  await expect(page.getByText('© ann, some rights reserved')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('name-search')).toHaveValue('common');
  await page.getByRole('button', { name: 'Compare with Common Yellowjacket' }).click();
  await page.getByTestId('take').click();
  await page.getByTestId('keep').click();
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  expect(inat.identified).toEqual([]);
});

test('does not download everything when a typed group was never chosen', async ({ page }) => {
  await page.goto('./new');
  await page.getByLabel('Search for a family, a genus or a species', { exact: true }).fill('tenax');
  await page.keyboard.press('Enter');
  await expect(page.getByText(hoverfly.preferred_common_name)).toBeVisible();
  await expect(page.getByTestId('download')).toHaveCount(0);
  await page.getByText(hoverfly.preferred_common_name).click();
  await page.getByTestId('download').click();
  await page.getByTestId('close-pack').click();
  await expect(page.getByTestId(`pack-${hoverfly.preferred_common_name}`)).toBeVisible();
});

test('someone who knows a place but no group gets everything there', async ({ page }) => {
  await page.route(/\/v2\/search\?/, (route) => json(route, { total_results: 1, results: [{ place: { id: 77, display_name: 'Exmoor National Park' } }] }));
  await page.goto('./new');
  const place = page.getByLabel('Country, region or park', { exact: true });
  await place.fill('exmoor');
  await place.press('Enter');
  await page.getByRole('button', { name: 'Exmoor National Park' }).click();
  await expect(page.getByRole('radio', { name: 'A place' })).toBeChecked();
  await expect(page.getByText('Exmoor National Park')).toBeVisible();
  const asked = page.waitForRequest((r) => /\/v2\/observations\?/.test(r.url()) && new URL(r.url()).searchParams.get('place_id') === '77');
  await page.getByTestId('download').click();
  expect(new URL((await asked).url()).searchParams.has('taxon_id')).toBe(false);
  await expect(page).toHaveURL(/\/pack\//);
});

test('the group form opens after another version saved a choice this one does not have', async ({ page }) => {
  await downloadPack(page);
  await page.goto('./manifest.json');
  const db = await saved(page);
  db.exec("UPDATE setting SET value = json_set(value, '$.records', 'from-later') WHERE key = 'last-group'");
  await save(page, db);
  await page.goto('./new');
  await expect(page.getByRole('radio', { name: 'One more name needed' })).toBeChecked();
});

test('a comment left unfinished is not sent with a later answer', async ({ page, inat }) => {
  await signIn(page);
  await downloadPack(page);
  await openPack(page);
  await nameIt(page, 'vespula');
  await page.getByTestId('unsure').click();
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await page.getByLabel('Previous record').click();
  await page.getByTestId('name-it').click();
  await page.getByTestId('add-comment').click();
  await page.getByTestId('comment').fill('unfinished thought');
  await page.goBack();

  inat.observations[0]!.taxon = common;
  await page.goBack();
  await page.getByTestId('outbox').click();
  await page.getByTestId('send').click();
  await page.getByTestId('decision-held').click();
  await page.getByTestId('confirm').click();
  await page.getByTestId('unsure').click();
  await expect(page.getByTestId('change')).toBeVisible();
  await expect(page.getByText('unfinished thought')).toBeHidden();
  await page.goBack();
  await page.getByTestId('send').click();
  await expect(page.getByTestId('outcome')).toHaveText('1 sent.');
  expect(inat.identified).toEqual([{ observation_id: inat.observations[0]!.uuid, taxon_id: ground.id, disagreement: false }]);
});

test('a second tab is refused instead of overwriting the first', async ({ page, context }) => {
  await downloadPack(page);
  const second = await context.newPage();
  await second.goto('./');
  await expect(second.getByText('Namely Wild is open in another tab.')).toBeVisible();
  await page.close();
  await second.reload();
  await expect(second.getByTestId('pack-Anything')).toBeVisible();
});

test('holding a key down decides one observation', async ({ page }) => {
  await downloadPack(page);
  await openPack(page);
  await page.waitForTimeout(500);
  await page.keyboard.down('r');
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(500);
    await page.keyboard.down('r');
  }
  await page.keyboard.up('r');
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
});
