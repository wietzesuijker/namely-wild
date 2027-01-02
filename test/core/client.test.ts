import { createApi, type ApiError } from '../../src/api/client';
import type { Observation } from '../../src/core/types';
import { germanica, identify, pack, vulgaris } from './helpers';

const answering = (status: number, body: unknown = null) => {
  const fetch = jest.fn(async () => new Response(body === null ? null : JSON.stringify(body), { status }));
  return { fetch, api: createApi({ fetch, gapMs: 0, token: async () => 'jwt' }) };
};

test.each([
  [401, 'auth'],
  [403, 'rejected'],
  [404, 'rejected'],
  [422, 'rejected'],
  [408, 'busy'],
  [429, 'busy'],
  [503, 'busy'],
])('status %i is %s', async (status, kind) => {
  await expect(answering(status).api.me()).rejects.toMatchObject({ kind, status });
});

test('a lost connection is offline, and a page that is not iNaturalist is unreadable', async () => {
  const lost = createApi({ gapMs: 0, fetch: async () => { throw new TypeError('Network request failed'); } });
  await expect(lost.observations([1])).rejects.toMatchObject({ kind: 'offline' });
  const portal = createApi({ gapMs: 0, fetch: async () => new Response('<html>Sign in to this wifi</html>') });
  await expect(portal.observations([1])).rejects.toMatchObject({ kind: 'unreadable' });
});

const raw = (id: number, over = {}) => ({
  id, uuid: `00000000-0000-4000-8000-00000000000${id}`, quality_grade: 'needs_id', user: { login: 'ann' }, ...over,
});

test('one observation that cannot be read does not hide the others', async () => {
  // The uuid becomes part of an address, so one that is not a uuid is never used.
  const { api } = answering(200, { total_results: 2, results: [raw(1), raw(2, { uuid: '../users/me' })] });
  const found = await api.observations([1, 2, 3]);
  expect(found.get(1)).toMatchObject({ id: 1, observer: 'ann' });
  expect(found.get(2)).toBe('unreadable');
  expect(found.has(3)).toBe(false);
});

test('a record marked only with what an animal left behind is told from one that shows the animal', async () => {
  const [EVIDENCE, ORGANISM, TRACK, GALL] = [22, 24, 26, 29];
  const mark = (controlled_value_id: number, vote_score = 0, controlled_attribute_id = EVIDENCE) => ({ controlled_attribute_id, controlled_value_id, vote_score });
  const signOnly = async (annotations?: unknown) => {
    const { api, fetch } = answering(200, { total_results: 1, results: [raw(1, { annotations })] });
    const { found } = await api.pack(pack.filter, 1, false);
    const fields = new URL(String((fetch.mock.calls as unknown[][])[0]![0])).searchParams.get('fields');
    expect(fields).toContain('annotations:(controlled_attribute_id:!t,controlled_value_id:!t,vote_score:!t)');
    return found[0]?.signOnly;
  };
  expect(await signOnly([mark(TRACK)])).toBe(true);
  expect(await signOnly([mark(ORGANISM), mark(TRACK)])).toBe(false);
  expect(await signOnly([mark(ORGANISM, -1), mark(TRACK)])).toBe(true);
  expect(await signOnly([mark(TRACK, -1)])).toBe(false);
  expect(await signOnly([mark(GALL)])).toBe(false);
  expect(await signOnly([mark(TRACK, 0, 1)])).toBe(false);
  expect(await signOnly([])).toBe(false);
  expect(await signOnly()).toBe(false);
  expect(await signOnly([{ controlled_attribute_id: null }])).toBe(false);
});

test('the end of a feed is judged by what iNaturalist has, not by what could be read of it', async () => {
  const page = (total_results: number) =>
    answering(200, { total_results, results: [raw(1), raw(2, { uuid: '../users/me' })] }).api.pack(pack.filter, 2, false);
  expect(await page(3)).toMatchObject({ found: [{ id: 1 }], ended: false });
  expect(await page(2)).toMatchObject({ found: [{ id: 1 }], ended: true });
});

test('a pack of records without a name still gets the names of the place', async () => {
  const { api, fetch } = answering(200, { total_results: 0, results: [] });
  const filter = { ...pack.filter, group: 'unnamed' as const, place: { id: 7, label: 'Here' } };
  await api.pack(filter, 20, false);
  await api.checklist(filter);
  const [records, names] = (fetch.mock.calls as unknown[][]).map((c) => new URL(String(c[0])).searchParams);
  expect(records!.get('identified')).toBe('false');
  expect(records!.has('iconic_taxa')).toBe(false);
  expect(names!.has('identified')).toBe(false);
  expect(names!.has('iconic_taxa')).toBe(false);
  expect(names!.get('place_id')).toBe('7');
});

test('a pack can ask for records that have waited a week', async () => {
  const { api, fetch } = answering(200, { total_results: 0, results: [] });
  await api.pack({ ...pack.filter, order: 'waited' }, 20, false);
  const asked = new URL(String((fetch.mock.calls as unknown[][])[0]![0])).searchParams;
  expect(Date.now() - Date.parse(asked.get('created_d2')!) - 7 * 86_400_000).toBeLessThan(5_000);
  expect(Date.now() - Date.parse(asked.get('created_d2')!)).toBeGreaterThanOrEqual(7 * 86_400_000);
  expect([asked.get('order_by'), asked.get('order'), asked.get('quality_grade')]).toEqual(['created_at', 'desc', 'needs_id']);
  await api.pack(pack.filter, 20, false);
  expect(String((fetch.mock.calls as unknown[][])[1]![0])).not.toContain('created_d2');
});

test('one name that cannot be read does not cost a pack its name list', async () => {
  const good = { count: 3, taxon: { id: 4, name: 'Vespula germanica' } };
  const list = (...results: unknown[]) =>
    answering(200, { total_results: results.length, results }).api.checklist(pack.filter);
  expect(await list(good, { count: 1, taxon: null })).toMatchObject([{ count: 3, taxon: { id: 4 } }]);
  expect(await list()).toEqual([]);
  await expect(list({ count: 1, taxon: null })).rejects.toMatchObject({ kind: 'unreadable' });
});

test('a species brings a photo to compare with only when its licence allows keeping one', async () => {
  const url = 'https://photos.test/9/square.jpeg';
  const listed = async (default_photo: unknown) => {
    const results = [{ count: 3, taxon: { id: 4, name: 'Vespula germanica', default_photo } }];
    return (await answering(200, { total_results: 1, results }).api.checklist(pack.filter))[0]!;
  };
  expect((await listed({ id: 9, url, attribution: '(c) ann', license_code: 'cc-by' })).photo)
    .toEqual({ id: 9, template: 'https://photos.test/9/{size}.jpeg', attribution: '(c) ann' });
  for (const none of [{ id: 9, url, attribution: '(c) ann', license_code: null }, null, undefined, { id: 'x' }])
    expect(await listed(none)).toMatchObject({ taxon: { id: 4 }, photo: null });
});

test('records are read fresh, past the five minutes that iNaturalist lets caches keep them', async () => {
  const { api, fetch } = answering(200, { total_results: 0, results: [] });
  await api.observations([1]);
  const [url, init] = fetch.mock.lastCall as unknown as [string, RequestInit];
  expect(new URL(url).searchParams.get('ttl')).toBe('-1');
  expect(init.cache).toBe('no-store');
});

test('an identification whose name was deleted is left out', async () => {
  const gone = { uuid: 'x', current: true, created_at: '', user: { login: 'bo' }, taxon: null };
  const { api } = answering(200, { total_results: 1, results: [raw(1, { identifications: [gone] })] });
  expect((await api.observations([1])).get(1)).toMatchObject({ identifications: [] });
});

test('a record says whether its names came from a suggestion, and under which licence it is', async () => {
  const by = (vision?: boolean) => ({
    uuid: 'x', current: true, created_at: '', user: { login: 'bo' }, taxon: { id: 1, name: 'Aves', rank: 'class', rank_level: 50 }, vision,
  });
  const read = async (extra: object) => (await answering(200, { total_results: 1, results: [raw(1, extra)] }).api.observations([1])).get(1);
  expect(await read({ license_code: 'cc-by-nc', identifications: [by(true), by(false), by()] })).toMatchObject({
    licence: 'cc-by-nc', identifications: [{ suggested: true }, { suggested: false }, { suggested: false }],
  });
  expect(await read({ license_code: null })).toMatchObject({ licence: null });
});

test('comments come with a record, and one that cannot be read does not cost the record', async () => {
  const comment = { uuid: 'c', created_at: '2026-08-02T10:00:00Z', body: 'See photo 2', user: { login: 'bo' } };
  const read = async (comments: unknown) =>
    (await answering(200, { total_results: 1, results: [raw(1, { comments })] }).api.observations([1])).get(1);
  expect(await read([comment, { ...comment, body: null }, { uuid: 'x' }, { ...comment, uuid: 'd', hidden: true }])).toMatchObject({
    comments: [{ uuid: 'c', login: 'bo', createdAt: '2026-08-02T10:00:00Z', body: 'See photo 2' }],
  });
  for (const none of [null, undefined]) expect(await read(none)).toMatchObject({ comments: [] });
  const earlier = { ...comment, uuid: 'b', created_at: '2026-08-02T11:00:00+09:00' };
  expect(await read([comment, earlier])).toMatchObject({ comments: [{ uuid: 'b' }, { uuid: 'c' }] });
});

test('an identification that a moderator hid keeps its name and loses its text', async () => {
  const one = { current: true, created_at: '', user: { login: 'bo' }, taxon: { id: 1, name: 'Aves', rank: 'class', rank_level: 50 }, body: 'Words' };
  const identifications = [{ ...one, uuid: 'a', hidden: true }, { ...one, uuid: 'b', hidden: false }];
  const { api } = answering(200, { total_results: 1, results: [raw(1, { identifications })] });
  expect((await api.observations([1])).get(1)).toMatchObject({ identifications: [{ uuid: 'a', body: null }, { uuid: 'b', body: 'Words' }] });
});

test('a comment is asked for with whether a moderator hid it', async () => {
  const { api, fetch } = answering(200, { total_results: 0, results: [] });
  await api.observations([1]);
  const [url] = fetch.mock.calls[0] as unknown as [string];
  expect(new URL(url).searchParams.get('fields')).toContain('hidden:!t,created_at:!t,body:!t,user:');
});

test('what people wrote, and they themselves, come with the numbers a report needs, if iNaturalist gives it', async () => {
  const comment = { uuid: 'c', created_at: '2026-08-02T10:00:00Z', body: 'Hi', user: { login: 'bo' } };
  const name = { uuid: 'i', current: true, created_at: '', user: { login: 'bo' }, taxon: { id: 1, name: 'Aves', rank: 'class', rank_level: 50 } };
  const { api, fetch } = answering(200, { total_results: 1, results: [
    raw(1, {
      user: { id: 21, login: 'ann' }, comments: [{ ...comment, id: 7, user: { id: 22, login: 'bo' } }, comment],
      identifications: [{ ...name, id: 8, user: { id: 22, login: 'bo' } }, { ...name, id: 'x' }],
    }),
  ] });
  const read = (await api.observations([1])).get(1) as Observation;
  expect(read.observerId).toBe(21);
  expect(read.comments!.map((c) => [c.id, c.userId])).toEqual([[7, 22], [undefined, undefined]]);
  expect(read.identifications.map((i) => [i.id, i.userId])).toEqual([[8, 22], [undefined, undefined]]);
  const fields = new URL(String((fetch.mock.calls as unknown[][])[0]![0])).searchParams.get('fields');
  expect(fields).toContain('identifications:(id:!t,');
  expect(fields).toContain('comments:(id:!t,');
  expect(fields!.match(/user:\(id:!t,/g)).toHaveLength(3);
});

test('a report says what, which one and why, and goes out under the account it was written for', async () => {
  const fetch = jest.fn(async () => new Response('{}', { status: 200 }));
  const token = jest.fn(async () => 'jwt');
  await createApi({ fetch, gapMs: 0, token }).report('Comment', 7, 'spam', 'ann');
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect([url, init.method]).toEqual(['https://api.inaturalist.org/v2/flags', 'POST']);
  expect(JSON.parse(String(init.body))).toEqual({ flag: { flaggable_type: 'Comment', flaggable_id: 7, flag: 'spam' } });
  expect(init.headers).toMatchObject({ Authorization: 'jwt' });
  expect(token).toHaveBeenCalledWith('ann');
});

test('the disagreement answer is sent only when it was asked', async () => {
  const { api, fetch } = answering(200, { results: [{ id: 9 }] });
  const sent = async (disagreement: boolean | null) => {
    await api.send('obs-1', identify(germanica, disagreement));
    const [, init] = fetch.mock.lastCall as unknown as [string, RequestInit];
    return JSON.parse(String(init.body)).identification;
  };
  expect(await sent(null)).toEqual({ observation_id: 'obs-1', taxon_id: 4 });
  expect(await sent(false)).toMatchObject({ disagreement: false });
  expect(await sent(true)).toMatchObject({ disagreement: true });
});

const UUID = '0e1c2b3a-0000-4000-8000-000000000009';
test.each([
  [UUID, germanica, { uuid: UUID, asSent: true }], ['../users/me', germanica, null], [undefined, germanica, null],
  [UUID, vulgaris, { uuid: UUID, asSent: false }], [UUID, undefined, { uuid: UUID, asSent: false }],
])('a name is sent and known by its uuid, and as the name sent only when the answer has that name, %s %j', async (uuid, taxon, kept) => {
  expect(await answering(200, { results: [{ id: 9, uuid, taxon }] }).api.send('obs-1', identify(germanica))).toEqual(kept);
});

test.each([[null], [{}], [{ results: [] }]])('a name counts as sent only when the answer has it, unlike %j', async (body) => {
  await expect(answering(200, body).api.send('obs-1', identify(germanica))).rejects.toMatchObject({ kind: 'unreadable' });
});

test('the names of a pack get a minute, a search twenty seconds, and the count around a photo eight', async () => {
  jest.useFakeTimers();
  const api = createApi({
    gapMs: 0,
    fetch: (_, init) => new Promise((answer, fail) => {
      init?.signal?.addEventListener('abort', () => fail(new Error('aborted')));
      setTimeout(() => answer(new Response('{"total_results":0,"results":[]}')), 50_000);
    }),
  });
  const names = expect(api.checklist(pack.filter)).resolves.toEqual([]);
  await jest.advanceTimersByTimeAsync(50_000);
  await names;
  const search = expect(api.searchTaxa('vespula')).rejects.toMatchObject({ kind: 'offline', status: 408 });
  await jest.advanceTimersByTimeAsync(20_000);
  await search;
  const near = expect(api.confirmedNear({ lat: 45.5, lng: -73.6 }, 4, 200)).rejects.toMatchObject({ kind: 'offline', status: 408 });
  await jest.advanceTimersByTimeAsync(8_000);
  await near;
  jest.useRealTimers();
});

test.each([
  ['arrives', 15_000, 30_000], ['gives up when the rest stays away', 15_000, 40_000],
])('on a slow connection an answer that has begun %s', async (_, begins, ends) => {
  jest.useFakeTimers();
  const api = createApi({
    gapMs: 0,
    fetch: (_, init) => new Promise((answer) => {
      setTimeout(() => answer(new Response(new ReadableStream({
        start(rest) {
          init?.signal?.addEventListener('abort', () => rest.error(new Error('aborted')));
          setTimeout(() => {
            if (init?.signal?.aborted) return;
            rest.enqueue(new TextEncoder().encode('{"total_results":0,"results":[]}'));
            rest.close();
          }, ends - begins);
        },
      }))), begins);
    }),
  });
  const search = api.searchTaxa('vespula').then(() => 'arrived', (e: ApiError) => e.status);
  await jest.advanceTimersByTimeAsync(ends);
  expect(await search).toBe(ends - begins < 20_000 ? 'arrived' : 408);
  jest.useRealTimers();
});

test.each([identify(germanica), { kind: 'pass' } as const])('a name asks for the sign-in of the account it goes out under', async (decision) => {
  const token = jest.fn(async () => 'jwt');
  const fetch = jest.fn(async () => Response.json({ results: [{ id: 9, uuid: '00000000-0000-4000-8000-000000000009' }] }));
  await createApi({ fetch, gapMs: 0, token }).send('obs-1', decision, undefined, 'ann');
  expect(token).toHaveBeenCalledWith('ann');
});

test('asks for names in the chosen language, as it is at that moment', async () => {
  const fetch = jest.fn<Promise<Response>, [string]>(async () => new Response('{"total_results":0,"results":[]}'));
  let language: 'fr' | 'nl' = 'fr';
  const api = createApi({ fetch: fetch as never, gapMs: 0, locale: async () => language });
  await api.observations([1]);
  language = 'nl';
  await api.searchTaxa('vos');
  expect(fetch.mock.calls.map(([url]) => new URL(url).searchParams.get('locale'))).toEqual(['fr', 'nl']);
});

test('every name in an answer says which language it was asked for in, and English says nothing', async () => {
  const given = { uuid: 'a', current: true, created_at: '', user: { login: 'bo' }, taxon: { id: 1, name: 'Aves', rank: 'class', rank_level: 50 } };
  const body = { total_results: 1, results: [raw(1, { taxon: given.taxon, identifications: [given] })] };
  const read = async (language: 'en' | 'nl') => {
    const api = createApi({ fetch: (async () => Response.json(body)) as never, gapMs: 0, locale: async () => language });
    const record = (await api.observations([1])).get(1) as Observation;
    return [record.taxon, ...record.identifications.map((i) => i.taxon)].map((t) => t?.language);
  };
  const dutch = await read('nl');
  expect(dutch).toEqual(['nl', 'nl']);
  expect(await read('en')).toEqual([undefined, undefined]);
});

test('confirmed records are counted around the position, for that taxon alone', async () => {
  const { api, fetch } = answering(200, { total_results: 3, results: [] });
  expect(await api.confirmedNear({ lat: 45.5, lng: -73.6 }, 4, 200)).toBe(3);
  const asked = new URL(String((fetch.mock.calls as unknown[][])[0]![0])).searchParams;
  expect(Object.fromEntries(asked)).toMatchObject({ taxon_id: '4', lat: '45.5', lng: '-73.6', radius: '200', quality_grade: 'research' });
});

describe('species near a record whose main photo may not be shown', () => {
  const near = (id: number, license_code: string | null) => ({
    count: 9, taxon: { id, name: `Vespula ${id}`, rank: 'species', rank_level: 10, default_photo: { id: id * 10, url: `https://p/${id * 10}/square.jpg`, license_code } },
  });
  const photos = (id: number, ...licences: (string | null)[]) => ({
    id, taxon_photos: licences.map((license_code, n) => ({ photo: { id: id * 10 + n, url: `https://p/${id * 10 + n}/square.jpg`, license_code } })),
  });
  const server = (answer: () => Response) => {
    const asked: string[] = [];
    const fetch = async (url: unknown) => {
      const { pathname } = new URL(String(url));
      asked.push(pathname);
      return pathname.startsWith('/v2/taxa/') ? answer()
        : new Response(JSON.stringify({ total_results: 3, results: [near(1, 'cc-by'), near(2, null), near(3, null)] }));
    };
    return { asked, api: createApi({ gapMs: 0, fetch: fetch as typeof globalThis.fetch }) };
  };
  const at = { lat: 45.5, lng: -73.6 };
  const shown = async (api: ReturnType<typeof createApi>, all?: boolean) => (await api.nearby(at, null, 50, all)).map((e) => e.photo?.id ?? null);

  test('get their first photo with an open licence, and are asked for once', async () => {
    const { api, asked } = server(() => new Response(JSON.stringify({ total_results: 2, results: [photos(2, null, null, 'cc-by-nc', 'cc0'), photos(3, null)] })));
    expect(await shown(api)).toEqual([10, 22, null]);
    expect(await shown(api)).toEqual([10, 22, null]);
    expect(asked.filter((path) => path.startsWith('/v2/taxa/'))).toEqual(['/v2/taxa/2,3']);
  });

  const answered = async (answer: () => Response) => {
    const { api, asked } = server(answer);
    expect(await shown(api)).toEqual([10, null, null]);
    expect(await shown(api)).toEqual([10, null, null]);
    return asked.filter((path) => path.startsWith('/v2/taxa/')).length;
  };

  test('stay without one when iNaturalist has none for them, and are not asked for again', async () => {
    expect(await answered(() => new Response(JSON.stringify({ total_results: 0, results: [] })))).toBe(1);
    expect(await answered(() => new Response('{}', { status: 422 }))).toBe(1);
    expect(await answered(() => new Response('<html>'))).toBe(1);
  });

  test('stay without one when iNaturalist has a fault, and are asked for again with the next record', async () => {
    expect(await answered(() => new Response('', { status: 503 }))).toBe(2);
    expect(await answered(() => new Response('', { status: 408 }))).toBe(2);
  });

  test('are all asked about when that matters, however many there are', async () => {
    const ids = Array.from({ length: 36 }, (_, i) => i + 1);
    const fetch = async (url: unknown) => {
      const asked = new URL(String(url)).pathname.match(/^\/v2\/taxa\/(.+)/)?.[1];
      const results = asked ? asked.split(',').map((id) => photos(Number(id), 'cc0')) : ids.map((id) => near(id, null));
      return new Response(JSON.stringify({ total_results: results.length, results }));
    };
    const found = async (all: boolean) =>
      (await shown(createApi({ gapMs: 0, fetch: fetch as typeof globalThis.fetch }), all)).filter((id) => id !== null).length;
    expect(await found(true)).toBe(36);
    expect(await found(false)).toBe(30);
  });

  test('are not passed off as having none after a fault, when that matters', async () => {
    await expect(shown(server(() => new Response('', { status: 503 })).api, true)).rejects.toMatchObject({ status: 503 });
    expect(await shown(server(() => new Response('{}', { status: 422 })).api, true)).toEqual([10, null, null]);
  });

  test('wait for another time when iNaturalist asks to slow down, refuses the sign-in or cannot be reached', async () => {
    await expect(shown(server(() => new Response('', { status: 401 })).api)).rejects.toMatchObject({ kind: 'auth' });
    await expect(shown(server(() => new Response('', { status: 429 })).api)).rejects.toMatchObject({ kind: 'busy' });
    await expect(shown(server(() => { throw new TypeError('no connection'); }).api)).rejects.toMatchObject({ kind: 'offline' });
  });
});
