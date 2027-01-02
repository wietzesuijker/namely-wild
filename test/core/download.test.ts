import { ApiError, type Api } from '../../src/api/client';
import type { Held } from '../../src/core/filter';
import type { ChecklistEntry, Observation, Taxon } from '../../src/core/types';
import type { WantedPhoto } from '../../src/db/store';
import { fillPack, removePack, topUp, wantsFill, type PhotoFiles } from '../../src/sync/download';
import {
  germanica, identification, identify, insects, memoryStore, observation, pack, taxon, vespidae, vespula, vulgaris,
} from './helpers';

const here = { lat: 45.5, lng: -73.6 };
const located = (id: number, over: Partial<Observation> = {}) => observation(id, { location: here, ...over });
const entry = (t: Taxon, count: number, photo: number | null = t.id + 70): ChecklistEntry =>
  ({ taxon: t, count, photo: photo === null ? null : { id: photo, template: `https://photos.test/${photo}/{size}.jpg`, attribution: '' } });
const others = [6, 7, 8, 9, 10].map((id) => entry(taxon(id, `Vespula ${id}`, [insects, vespidae, vespula]), 1, null));
const pictured = [entry(germanica, 9), ...[6, 7, 8].map((id) => entry(taxon(id, `Vespula ${id}`, [insects, vespidae, vespula]), 3))];
const wifi = { signedIn: false, ahead: () => undefined };
const practice = { ...pack, id: 'p', kind: 'practice' as const };

/** Behaves like iNaturalist for what a feed reads, newest record first. */
function fakeServer(observations: Observation[]) {
  const records = new Map(observations.map((o) => [o.id, o]));
  const asked = { pack: [] as (Held | null)[], nearby: [] as (number | null)[], radius: [] as number[] };
  const server = {
    records, asked,
    near: [entry(germanica, 9), ...others] as ChecklistEntry[],
    unreadable: new Set<number>(),
    api: {
      pack: async (_: unknown, size: number, __: boolean, kind: string, held: Held | null) => {
        asked.pack.push(held);
        const all = [...records.values()].sort((a, b) => b.id - a.id);
        const left = kind === 'practice' || !held ? all : all.filter((o) => o.id < held.min);
        return { found: left.slice(0, size).filter((o) => !server.unreadable.has(o.id)), ended: left.length <= size };
      },
      observations: async (ids: number[]) =>
        new Map(ids.flatMap((id) => (records.has(id) ? [[id, server.unreadable.has(id) ? 'unreadable' : records.get(id)!]] : []))),
      nearby: async (_: unknown, within: number | null, radius: number) => {
        asked.nearby.push(within);
        asked.radius.push(radius);
        return server.near;
      },
      checklist: async () => [entry(vulgaris, 9)],
      taxa: async (ids: number[]) => [insects, vespidae, vespula].filter((t) => ids.includes(t.id)),
    } as unknown as Api,
  };
  return server;
}

function fakeFiles(fails: (w: WantedPhoto) => boolean = () => false) {
  const saved: string[] = [];
  const removed: string[] = [];
  const files: PhotoFiles = {
    save: async (w) => {
      if (fails(w)) throw new Error('network');
      saved.push(`${w.photo.id} ${w.size}`);
      return { uri: `file://${w.photo.id}-${w.size}`, bytes: 100 };
    },
    remove: async (uri) => void removed.push(uri),
  };
  return { files, saved, removed };
}

test('a new feed gets its records, their photos, the species near each one and the names, and removing it removes the files', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1), located(2, { taxon: germanica }), observation(3)]);
  const { files, saved, removed } = fakeFiles();
  await store.addPack(pack);
  expect(wantsFill((await store.packs())[0]!)).toBe(true);
  expect(await fillPack(store, server.api, files, 'q', wifi)).toBe(0);

  const [filled] = await store.packs();
  expect(filled).toMatchObject({ total: 3, exhausted: true, photosMissing: 0, referencesMissing: 0, nearbyMissing: 0, namesReady: true });
  expect(wantsFill(filled!)).toBe(false);
  expect(saved.sort()).toEqual(['10 large', '20 large', '30 large', '74 medium']);
  expect(server.asked.nearby).toEqual([vespidae.id, vespidae.id]);
  expect(await store.nearby('obs-2')).toMatchObject({ radiusKm: 50, species: [{ taxon: germanica, count: 9, uri: 'file://74-medium' }] });
  expect(await store.nearby('obs-3')).toEqual({ radiusKm: 50, species: [] });
  expect((await store.searchTaxa('vespidae', 'q')).length).toBe(1);
  expect((await store.searchTaxa('common yellowjacket', 'q')).length).toBe(1);

  await removePack(store, files, 'q');
  expect(removed).toHaveLength(4);
  expect(await store.photoBytes()).toBe(0);
});

test('a feed that runs low goes on below the records it has, until there are no more', async () => {
  const store = await memoryStore();
  const server = fakeServer(Array.from({ length: 25 }, (_, i) => observation(i + 1)));
  const { files } = fakeFiles();
  await store.addPack(pack);
  await fillPack(store, server.api, files, 'q', wifi);
  expect(await store.packs()).toMatchObject([{ total: 20, exhausted: false }]);
  await fillPack(store, server.api, files, 'q', wifi);
  expect(server.asked.pack).toEqual([null]);

  for (const o of (await store.observations('q')).slice(0, 11)) await store.decide(o, identify(germanica));
  await fillPack(store, server.api, files, 'q', wifi);
  expect(server.asked.pack).toEqual([null, { min: 6, max: 25 }]);
  expect(await store.packs()).toMatchObject([{ total: 25, exhausted: true, photosMissing: 0 }]);
  expect((await store.observations('q')).map((o) => o.id).slice(18)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  for (const o of await store.observations('q')) await store.decide(o, identify(germanica));
  await fillPack(store, server.api, files, 'q', wifi);
  expect(server.asked.pack).toHaveLength(2);
});

test('few species near a record widens the lookup once', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1)]);
  server.near = [entry(germanica, 2)];
  await store.addPack(pack);
  await fillPack(store, server.api, fakeFiles().files, 'q', wifi);
  expect(server.asked.radius).toEqual([50, 500]);
  expect(await store.nearby('obs-1')).toMatchObject({ radiusKm: 500 });
});

test('a fill that iNaturalist is too busy for stops at that record, keeps the photos, and goes on the next time', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1), located(2), located(3)]);
  const { files } = fakeFiles();
  let busy = true;
  const api = { ...server.api, nearby: async (...a: Parameters<Api['nearby']>) => {
    if (busy && server.asked.nearby.length === 1) throw new ApiError('busy', '', 429);
    return server.api.nearby(...a);
  } } as Api;
  await store.addPack(pack);
  await expect(fillPack(store, api, files, 'q', wifi)).rejects.toMatchObject({ kind: 'busy' });
  expect(server.asked.nearby).toHaveLength(1);
  expect(await store.packs()).toMatchObject([{ total: 3, photosMissing: 0, nearbyMissing: 2, namesReady: false }]);
  busy = false;
  await fillPack(store, api, files, 'q', wifi);
  expect(server.asked.nearby).toHaveLength(3);
  expect(await store.packs()).toMatchObject([{ nearbyMissing: 0, namesReady: true }]);
});

test('a record iNaturalist will not answer for does not hold up the ones after it', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1), located(2)]);
  let first = true;
  const api = { ...server.api, nearby: async (...a: Parameters<Api['nearby']>) => {
    if (first) { first = false; throw new ApiError('rejected', '', 422); }
    return server.api.nearby(...a);
  } } as Api;
  await store.addPack(pack);
  await fillPack(store, api, fakeFiles().files, 'q', wifi);
  expect(await store.packs()).toMatchObject([{ nearbyMissing: 0 }]);
  expect((await store.nearby('obs-2'))!.species).toEqual([]);
  expect((await store.nearby('obs-1'))!.species).toHaveLength(1);
});

test('a download that fails to get names still finishes its photos first', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1), located(2)]);
  const api = { ...server.api, checklist: async () => { throw new ApiError('busy', ''); } } as Api;
  await store.addPack(pack);
  await expect(fillPack(store, api, fakeFiles().files, 'q', wifi)).rejects.toMatchObject({ kind: 'busy' });
  expect(await store.packs()).toMatchObject([{ photosMissing: 0, referencesMissing: 0, namesReady: false }]);
});

test('a name given to a record, and its genus, can be found offline even if the area checklist lacks them', async () => {
  const polistes = taxon(6, 'Polistes', [insects, vespidae]);
  const rare = taxon(7, 'Polistes dominula', [insects, vespidae, polistes]);
  const rival = taxon(8, 'Polistes gallicus', [insects, vespidae, polistes]);
  const store = await memoryStore();
  const server = fakeServer([observation(1, { taxon: rare, identifications: [identification('ann', rival)] })]);
  const api = { ...server.api, taxa: async (ids: number[]) => [insects, vespidae, vespula, polistes].filter((t) => ids.includes(t.id)) } as Api;
  await store.addPack(pack);
  await fillPack(store, api, fakeFiles().files, 'q', wifi);
  expect((await store.searchTaxa('polistes', 'q')).map((t) => t.name).sort())
    .toEqual(['Polistes', 'Polistes dominula', 'Polistes gallicus']);
});

test('a download resumes where it stopped', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1), located(2), located(3)]);
  let broken = true;
  const { files, saved } = fakeFiles((w) => broken && w.photo.id === 20);
  await store.addPack(pack);
  expect(await fillPack(store, server.api, files, 'q', wifi)).toBe(1);
  expect(await store.packs()).toMatchObject([{ photosMissing: 1, namesReady: true }]);
  broken = false;
  expect(await fillPack(store, server.api, files, 'q', wifi)).toBe(0);
  expect(saved.sort()).toEqual(['10 large', '20 large', '30 large', '74 medium']);
  expect(server.asked.nearby).toHaveLength(3);
});

test('a photo no longer on iNaturalist does not keep a pack unfinished', async () => {
  const photo = (id: number, at = 'a') => ({ id, template: `https://photos.test/${id}/${at}/{size}.jpg`, attribution: '' });
  const start = [
    observation(1, { photos: [photo(10), photo(11)] }), observation(2), observation(3),
    observation(4, { photos: [photo(40)] }), observation(5), observation(6),
  ];
  const store = await memoryStore();
  const server = fakeServer(start);
  const { files } = fakeFiles(({ photo: { id, template } }) => [11, 20, 30, 50, 60].includes(id) || template.includes('40/a'));
  await store.addPack(pack);
  await topUp(store, server.api, 'q', false);
  await store.decide(start[2]!, identify(germanica));
  server.records.set(1, { ...start[0]!, photos: [photo(10)], identifications: [] });
  server.records.delete(2);
  server.records.delete(3);
  server.records.set(4, { ...start[3]!, photos: [photo(40, 'b')] });
  server.unreadable.add(5);
  server.records.set(6, { ...start[5]!, photos: [photo(61)] });

  expect(await fillPack(store, server.api, files, 'q', wifi)).toBe(1);

  const kept = (await store.observations('q')).sort((a, b) => a.id - b.id);
  expect(kept.map((o) => [o.id, o.photos.map((p) => p.id)])).toEqual([[1, [10]], [3, []], [4, [40]], [5, [50]], [6, [61]]]);
  expect(kept[0]!.identifications).toEqual(start[0]!.identifications);
  expect(await store.packs()).toMatchObject([{ total: 5, photosMissing: 1 }]);

  expect(await store.undo('obs-3')).toBe(true);
  expect(await store.packs()).toMatchObject([{ total: 4 }]);
});

test('a download that fails offline keeps every record', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1)]);
  const api = { ...server.api, observations: async () => { throw new ApiError('offline', 'no network'); } } as Api;
  await store.addPack(pack);
  expect(await fillPack(store, api, fakeFiles(() => true).files, 'q', wifi)).toBe(2);
  expect(await store.packs()).toMatchObject([{ total: 1, photosMissing: 1, namesReady: true }]);
});

test('a species photo that cannot be had leaves the pack ready', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1)]);
  await store.addPack(pack);
  expect(await fillPack(store, server.api, fakeFiles((w) => w.size === 'medium').files, 'q', wifi)).toBe(1);
  expect(await store.packs()).toMatchObject([{ namesReady: true, photosMissing: 0, referencesMissing: 1 }]);
});

test('two feeds that want the same photo fetch it once', async () => {
  const store = await memoryStore();
  const { api } = fakeServer([located(1)]);
  await store.addPack(pack);
  await store.addPack({ ...pack, id: 'r' });
  const saved: string[] = [];
  const save: PhotoFiles['save'] = async ({ photo, size }) => {
    saved.push(`${photo.id} ${size}`);
    await new Promise((done) => setTimeout(done, 5));
    return { uri: `${photo.id}`, bytes: 1 };
  };
  const files = { save, remove: async () => {} };
  await Promise.all([fillPack(store, api, files, 'q', wifi), fillPack(store, api, files, 'r', wifi)]);
  expect(saved.sort()).toEqual(['10 large', '74 medium']);
});

test('asking twice for the same feed at once fills it once', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1)]);
  await store.addPack(pack);
  const { files } = fakeFiles();
  await Promise.all([fillPack(store, server.api, files, 'q', wifi), fillPack(store, server.api, files, 'q', wifi)]);
  expect(server.asked.pack).toHaveLength(1);
});

test('on mobile data only the next five records get their photos', async () => {
  const store = await memoryStore();
  const server = fakeServer(Array.from({ length: 8 }, (_, i) => located(i + 1)));
  const { files, saved } = fakeFiles();
  await store.addPack(pack);
  await fillPack(store, server.api, files, 'q', { signedIn: false, ahead: () => 5 });
  expect(saved.sort()).toEqual(['40 large', '50 large', '60 large', '70 large', '74 medium', '80 large']);
  expect(await store.packs()).toMatchObject([{ photosMissing: 3, nearbyMissing: 0 }]);
});

test('a download that turns slow stops after the next few records, and goes on with all once it is quick', async () => {
  const store = await memoryStore();
  const server = fakeServer(Array.from({ length: 20 }, (_, i) => located(i + 1)));
  const { files, saved } = fakeFiles();
  await store.addPack(pack);
  let slow = false;
  const turning = { ...files, save: async (w: WantedPhoto) => { slow = saved.length >= 7; return files.save(w); } };
  const large = () => saved.filter((s) => s.endsWith('large')).length;
  const fill = () => fillPack(store, server.api, turning, 'q', { signedIn: false, ahead: () => (slow ? 5 : undefined) });
  await fill();
  expect(large()).toBeGreaterThanOrEqual(7);
  expect(large()).toBeLessThan(13);
  slow = false;
  turning.save = files.save;
  await fill();
  expect(large()).toBe(20);
});

test('a practice feed keeps only records whose species can be picked among enough others', async () => {
  const store = await memoryStore();
  const settled = (id: number, t: Taxon) => located(id, { grade: 'research', taxon: t });
  const server = fakeServer([settled(1, germanica), settled(2, vulgaris), settled(3, germanica)]);
  server.near = pictured;
  await store.addPack(practice);
  await fillPack(store, server.api, fakeFiles().files, 'p', wifi);
  expect((await store.observations('p')).map((o) => o.id)).toEqual([3, 1]);
  expect((await store.nearby('obs-1'))!.species.map((e) => e.taxon.id)).toEqual([4, 6, 7, 8]);

  await store.practise(settled(3, germanica), germanica, 4);
  await store.removePack('p');
  await store.addPack(practice);
  await fillPack(store, server.api, fakeFiles().files, 'p', wifi);
  expect((await store.observations('p')).map((o) => o.id)).toEqual([1]);
});

const many = (count: number) => Array.from({ length: count }, (_, i) => observation(i + 1));

test('a record that cannot be read does not end a feed', async () => {
  const store = await memoryStore();
  const server = fakeServer(many(25));
  server.unreadable.add(15);
  await store.addPack(pack);
  expect(await topUp(store, server.api, 'q', false)).toBe(19);
  expect(await store.packs()).toMatchObject([{ total: 19, exhausted: false }]);
});

test('two calls for the same feed at once share one answer, and the feed goes on', async () => {
  const store = await memoryStore();
  const server = fakeServer(many(25));
  await store.addPack(pack);
  const both = [topUp(store, server.api, 'q', false), fillPack(store, server.api, fakeFiles().files, 'q', wifi)];
  expect((await Promise.all(both))[0]).toBe(20);
  expect(server.asked.pack).toHaveLength(1);
  expect(await store.packs()).toMatchObject([{ total: 20, exhausted: false }]);
});

test.each([
  ['a random feed', { ...pack, filter: { ...pack.filter, order: 'random' as const } }, true],
  ['a practice feed', { ...practice, id: 'q' }, true],
  ['a feed in order', pack, false],
])('a batch that brings nothing new ends %s: %s', async (_, feed, exhausted) => {
  const store = await memoryStore();
  const api = { pack: async () => ({ found: many(1), ended: false }) } as unknown as Api;
  await store.addPack(feed, many(1));
  expect(await topUp(store, api, 'q', false)).toBe(0);
  expect(await store.packs()).toMatchObject([{ exhausted }]);
});

test('a feed goes on past records that are decided already, until there is something to decide', async () => {
  const store = await memoryStore();
  const server = fakeServer(many(70));
  await store.addPack({ ...pack, id: 'before' }, many(70).slice(30));
  for (const o of many(70).slice(30)) await store.decide(o, identify(germanica));
  await store.addPack(pack);
  await fillPack(store, server.api, fakeFiles().files, 'q', wifi);
  expect(await store.packs('q')).toMatchObject([{ total: 60, decided: 40 }]);
});

test('a feed whose records are all decided asks only so often in one go', async () => {
  const store = await memoryStore();
  const server = fakeServer(many(200));
  await store.addPack({ ...pack, id: 'before' }, many(200));
  for (const o of many(200)) await store.decide(o, identify(germanica));
  await store.addPack(pack);
  await fillPack(store, server.api, fakeFiles().files, 'q', wifi);
  expect(server.asked.pack).toHaveLength(5);
});

describe('a record whose lookup always fails', () => {
  /** Record `id` lies at latitude `id`. The feed looks at the highest first. */
  async function fillWith(failing: number[], error: ApiError) {
    const store = await memoryStore();
    const server = fakeServer([1, 2, 3, 4, 5].map((id) => observation(id, { location: { lat: id, lng: 0 } })));
    const tried: number[] = [];
    const api = { ...server.api, nearby: async (...a: Parameters<Api['nearby']>) => {
      tried.push(a[0].lat);
      if (failing.includes(a[0].lat)) throw error;
      return server.api.nearby(...a);
    } } as Api;
    await store.addPack(pack);
    const ended = await fillPack(store, api, fakeFiles().files, 'q', wifi).catch((e: unknown) => e);
    return { ended, tried, pack: (await store.packs())[0]! };
  }

  test.each([
    ['a server error', new ApiError('busy', '', 503)], ['a timeout', new ApiError('offline', '', 408)],
  ])('waits for the next fill after %s, and the others and the names go on', async (_, error) => {
    const { ended, tried, pack } = await fillWith([5, 2], error);
    expect(ended).toBe(0);
    expect(tried).toEqual([5, 4, 3, 2, 1]);
    expect(pack).toMatchObject({ nearbyMissing: 2, namesReady: true });
  });

  test('stops the fill when the one after it fails too', async () => {
    const error = new ApiError('busy', '', 503);
    expect(await fillWith([4, 3], error)).toMatchObject({ ended: error, tried: [5, 4, 3], pack: { nearbyMissing: 4 } });
  });

  test.each([['too many requests', new ApiError('busy', '', 429)], ['no network', new ApiError('offline', '')]])(
    'stops the fill at once after %s', async (_, error) => {
      expect(await fillWith([4], error)).toMatchObject({ ended: error, tried: [5, 4] });
    });
});

test('practice leaves out a record that shows only what an animal left behind, and naming keeps it', async () => {
  const store = await memoryStore();
  const settled = (id: number, over = {}) => located(id, { grade: 'research', taxon: germanica, ...over });
  const server = fakeServer([settled(1), settled(2, { signOnly: true })]);
  server.near = pictured;
  for (const [feed, kept] of [[practice, [1]], [pack, [2, 1]]] as const) {
    await store.addPack(feed);
    await fillPack(store, server.api, fakeFiles().files, feed.id, wifi);
    expect((await store.observations(feed.id)).map((o) => o.id)).toEqual(kept);
  }
});

test.each([['near by', 50], ['further away', 500]])('practice keeps a record for later when a fault %s hides whether its species have a photo', async (_, faulty) => {
  const store = await memoryStore();
  const server = fakeServer([located(1, { grade: 'research', taxon: germanica })]);
  server.near = pictured;
  let fault = true;
  const api = { ...server.api, nearby: async (...a: Parameters<Api['nearby']>) => {
    const found = await server.api.nearby(...a);
    if (!fault) return found;
    if (a[2] < faulty) return [];
    if (a[3]) throw new ApiError('busy', '', 503);
    return found.map((e) => ({ ...e, photo: null }));
  } } as Api;
  await store.addPack(practice);
  await fillPack(store, api, fakeFiles().files, 'p', wifi);
  expect(await store.packs()).toMatchObject([{ total: 1, nearbyMissing: 1 }]);
  fault = false;
  await fillPack(store, api, fakeFiles().files, 'p', wifi);
  expect(await store.packs()).toMatchObject([{ total: 1, nearbyMissing: 0 }]);
});

test('practice leaves nothing behind of a record it rejects, never gets it again, and draws on for others', async () => {
  const store = await memoryStore();
  const settled = (id: number, t: Taxon) => located(id, { grade: 'research', taxon: t });
  const unfit = Array.from({ length: 20 }, (_, i) => settled(i + 100, vulgaris));
  const fit = Array.from({ length: 15 }, (_, i) => settled(i + 1, germanica));
  const server = fakeServer([...unfit, ...fit]);
  server.near = pictured;
  let draw = 0;
  const api = { ...server.api, pack: async () => ({ found: draw++ === 0 ? unfit : [...unfit.slice(5), ...fit], ended: false }) } as unknown as Api;
  const { files, saved, removed } = fakeFiles();
  await store.addPack(practice);
  expect(await fillPack(store, api, files, 'p', wifi)).toBe(0);

  expect(draw).toBe(2);
  expect(server.asked.radius.filter((r) => r === 50)).toHaveLength(35);
  expect((await store.observations('p')).map((o) => o.id)).toEqual(fit.map((o) => o.id));
  expect(removed.sort()).toEqual(unfit.map((o) => `file://${o.id * 10}-large`).sort());
  expect(saved).toHaveLength(20 + 15 + pictured.length);
  expect(await store.photoBytes()).toBe((15 + pictured.length) * 100);
});

test.each([['that feed', 'q'], ['every feed', null]])('removing %s during its fill leaves no photos behind', async (_, which) => {
  const store = await memoryStore();
  const server = fakeServer([located(1), located(2)]);
  const { files, saved, removed } = fakeFiles();
  const save = files.save;
  let once: Promise<void> | null = null;
  files.save = async (w) => {
    await (once ??= removePack(store, files, which));
    return save(w);
  };
  await store.addPack(pack);
  expect(await fillPack(store, server.api, files, 'q', wifi)).toBe(0);
  expect(saved.length).toBeGreaterThan(0);
  expect(removed).toHaveLength(saved.length);
  expect(await store.photoBytes()).toBe(0);
});

test('a feed removed while its records are on their way ends its fill quietly', async () => {
  const store = await memoryStore();
  const server = fakeServer([located(1)]);
  const { files } = fakeFiles();
  const api = { ...server.api, pack: async (...a: Parameters<Api['pack']>) => {
    await removePack(store, files, 'q');
    return server.api.pack(...a);
  } } as Api;
  await store.addPack(pack);
  expect(await fillPack(store, api, files, 'q', wifi)).toBe(0);
  expect(await store.packs()).toEqual([]);
});

test('a trip saves every record it was asked for with its photos, also on mobile data, and then stops', async () => {
  const store = await memoryStore();
  const server = fakeServer(many(90));
  await store.addPack({ ...pack, filter: { ...pack.filter, trip: 50 } });
  await fillPack(store, server.api, fakeFiles().files, 'q', { signedIn: false, ahead: () => 5 });
  const [filled] = await store.packs();
  expect(filled).toMatchObject({ total: 50, exhausted: false, photosMissing: 0, referencesMissing: 0, nearbyMissing: 0 });
  expect(wantsFill(filled!)).toBe(false);
  const asked = server.asked.pack.length;
  for (const o of await store.observations('q')) await store.decide(o, { kind: 'pass' });
  await fillPack(store, server.api, fakeFiles().files, 'q', wifi);
  expect(server.asked.pack).toHaveLength(asked);
});

test('a trip with fewer records than it was asked for takes them all', async () => {
  const store = await memoryStore();
  await store.addPack({ ...pack, filter: { ...pack.filter, trip: 100 } });
  await fillPack(store, fakeServer(many(63)).api, fakeFiles().files, 'q', wifi);
  const [filled] = await store.packs();
  expect(filled).toMatchObject({ total: 63, exhausted: true });
  expect(wantsFill(filled!)).toBe(false);
});
