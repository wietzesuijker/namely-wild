import { ApiError, type Api } from '../api/client';
import { NEAR_KM } from '../core/filter';
import { lookupTaxon, shortlist } from '../core/nearby';
import { speciesOf } from '../core/practice';
import type { Observation } from '../core/types';
import type { KeptSize, Pack, Store, WantedPhoto } from '../db/store';

const PARALLEL_PHOTOS = 4;
export const TAXA_PER_REQUEST = 200;
/** A feed asks for more once fewer than this many records are left to decide on. */
export const LOW = 10;
const BATCH = 20;
/** Records can be decided already or turn out unfit for practice, so one fill asks for more up to this many times. */
const BATCHES = 5;
/** With fewer species than this around a record, the lookup is widened once. */
const FEW = 6;
const FAR_KM = 500;

export type PhotoFiles = {
  save(wanted: WantedPhoto): Promise<{ uri: string; bytes: number }>;
  remove(uri: string): Promise<void>;
};
/** `ahead` tells for how many records to save photos, undefined for all. It is asked again during a fill. */
export type FillOptions = { signedIn: boolean; ahead: () => number | undefined };

/** How many records a trip still lacks. None for a feed that refills as it goes. */
export const tripLacks = (p: Pack) => (p.exhausted || !p.filter.trip ? 0 : Math.max(0, p.filter.trip - p.total));
/** Whether a feed should be given more records. */
export const runsLow = (p: Pack) => (p.filter.trip ? tripLacks(p) > 0 : !p.exhausted && p.total - p.decided < LOW);
/** Whether `fillPack` has anything to do for a pack. */
export const wantsFill = (p: Pack) =>
  runsLow(p) || p.photosMissing + p.referencesMissing + p.nearbyMissing > 0 || !p.namesReady;

/** A second call for the same feed joins the one under way. */
const join = (under: Map<string, Promise<number>>, packId: string, job: () => Promise<number>) => {
  const one = under.get(packId) ?? job().finally(() => under.delete(packId));
  under.set(packId, one);
  return one;
};
const toppingUp = new Map<string, Promise<number>>();
const filling = new Map<string, Promise<number>>();

/** Gives a feed that runs low its next records. Returns how many more it can show. */
export const topUp = (store: Store, api: Api, packId: string, signedIn: boolean) => join(toppingUp, packId, async () => {
  const [pack] = await store.packs(packId);
  if (!pack || !runsLow(pack)) return 0;
  const random = pack.kind === 'practice' || pack.filter.order === 'random';
  // All records of a batch can be by people hidden here. Then the next batch is asked for.
  for (let batch = 0; batch < BATCHES; batch++) {
    const { found, ended } = await api.pack(pack.filter, Math.min(BATCH, tripLacks(pack) || BATCH), signedIn, pack.kind, await store.held(packId));
    const added = await store.addRecords(packId, found);
    // A random draw that brings nothing new has little left to bring.
    const last = ended || (random && added === 0);
    if (last) await store.exhaust(packId);
    const [now] = await store.packs(packId);
    const more = now ? now.total - pack.total : 0;
    if (more > 0 || last || added === 0 || !now) return more;
  }
  return 0;
});

// Two feeds can want the same photo and would write the same file. A size has its own files.
const turns: Record<KeptSize, Promise<unknown>> = { large: Promise.resolve(), medium: Promise.resolve() };
const inTurn = <T>(size: KeptSize, job: () => Promise<T>): Promise<T> => {
  const mine = turns[size].then(job);
  turns[size] = mine.catch(() => {});
  return mine;
};

/**
 * Fetches whatever a feed still lacks: more records if it runs low, photos, the species near each record, names.
 * Call it again to resume, it does nothing twice. Returns how many photos failed.
 * Throws what stopped it, and then leaves the records not yet looked up for the next call. So does one whose lookup fails alone.
 */
export const fillPack = (store: Store, api: Api, files: PhotoFiles, packId: string, options: FillOptions) =>
  join(filling, packId, () => fill(store, api, files, packId, options).catch(async (e: unknown) => {
    // A feed removed during its fill refuses what is still written to it.
    if ((await store.packs(packId)).length > 0) throw e;
    return 0;
  }).finally(async () => discard(store, files, await store.sweep())));

async function fill(store: Store, api: Api, files: PhotoFiles, packId: string, { signedIn, ahead }: FillOptions) {
  let failed = 0;
  const [start] = await store.packs(packId);
  const batches = BATCHES + (start ? Math.ceil(tripLacks(start) / BATCH) : 0);
  for (let batch = 0; batch < batches; batch++) {
    const added = await topUp(store, api, packId, signedIn);
    failed = await complete(store, api, files, packId, ahead);
    const [pack] = await store.packs(packId);
    if (added === 0 || !pack || !runsLow(pack)) break;
  }
  return failed;
}

async function learn(store: Store, api: Api, ids: number[]) {
  const known = new Set((await store.taxa(ids)).map((t) => t.id));
  const unknown = [...new Set(ids)].filter((id) => !known.has(id));
  for (let i = 0; i < unknown.length; i += TAXA_PER_REQUEST)
    await store.saveTaxa(await api.taxa(unknown.slice(i, i + TAXA_PER_REQUEST)));
}

/**
 * Looks up what is recorded around one record. A practice record leaves the feed when there is too little to choose from,
 * or when it shows a track or a feather where the choices show whole animals.
 */
async function lookUp(store: Store, api: Api, pack: Pack, o: Observation) {
  const practice = pack.kind === 'practice';
  const unfit = () => (practice ? store.dropRecord(pack.id, o.uuid) : store.saveNearby(o.uuid, [], NEAR_KM));
  if (!o.location || (practice && (!o.taxon || o.signOnly))) return unfit();
  const ancestors = await store.taxa(o.taxon?.ancestors ?? []);
  const within = lookupTaxon(o.taxon, ancestors);
  try {
    let radius = NEAR_KM;
    // Practice leaves out a record whose species have no photo, so there it has to be certain that they have none.
    let found = await api.nearby(o.location, within, radius, practice);
    if (found.length < FEW) found = await api.nearby(o.location, within, (radius = FAR_KM), practice);
    const kept = shortlist(found, pack.kind, o.taxon && speciesOf(o.taxon, ancestors));
    return kept ? store.saveNearby(o.uuid, kept, radius) : unfit();
  } catch (e) {
    // A record iNaturalist will not answer for must not stop the ones after it. Anything else will pass.
    if (e instanceof ApiError && (e.kind === 'rejected' || e.kind === 'unreadable')) return unfit();
    throw e;
  }
}

/** Fetches what the records of a feed still lack. */
async function complete(store: Store, api: Api, files: PhotoFiles, packId: string, ahead: FillOptions['ahead']): Promise<number> {
  const [pack] = await store.packs(packId);
  if (!pack) return 0;

  const failed = new Map<string, WantedPhoto>();
  const key = (w: WantedPhoto) => `${w.photo.id} ${w.size}`;
  // Whoever asked for a trip was told its size, and needs all of it before the signal is gone.
  const goal = () => (pack.filter.trip ? undefined : ahead());
  const savePhotos = (size: KeptSize) => inTurn(size, async () => {
    const far = goal();
    const missing = (await store.missingPhotos(packId, far)).filter((w) => w.size === size && !failed.has(key(w)));
    const worker = async () => {
      for (let next = missing.shift(); next && goal() === far; next = missing.shift()) {
        try {
          const { uri, bytes } = await files.save(next);
          await store.savePhoto(next.photo.id, next.size, uri, bytes);
        } catch {
          failed.set(key(next), next);
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_PHOTOS }, worker));
    return goal() === far;
  });
  // The connection can turn slow or quick on the way, and then other photos are due.
  const photos = async (size: KeptSize) => { while (!(await savePhotos(size))); };

  const nearby = async () => {
    const todo = await store.withoutNearby(packId);
    // The family of a record is among its ancestors, and only a known taxon tells which one it is.
    await learn(store, api, todo.flatMap((o) => o.taxon?.ancestors ?? []));
    // Each record gets its species photos before the next is looked up, so the first is complete early.
    let skipped = false;
    for (const o of todo) {
      try {
        await lookUp(store, api, pack, o);
        skipped = false;
      } catch (e) {
        // One record can be too much for iNaturalist every time. Two in a row means that it is down.
        if (skipped || !(e instanceof ApiError && (e.status === 408 || e.status >= 500))) throw e;
        skipped = true;
      }
      await photos('medium');
    }
    await photos('medium');
  };

  // Both run to the end even if one fails, so nothing is still writing once the feed is released.
  const [, looked] = await Promise.allSettled([photos('large'), nearby()]);
  const gone = [...failed.values()].filter((w) => w.size === 'large').map((w) => w.photo.id);
  if (gone.length > 0 && (await dropGonePhotos(store, api, packId, new Set(gone)))) {
    gone.forEach((id) => failed.delete(`${id} large`));
    await photos('large');
  }
  if (looked.status === 'rejected') throw looked.reason;

  // Last, because it only serves the search by name.
  if (!pack.namesReady) await store.saveChecklist(packId, await api.checklist(pack.filter));
  await learn(store, api, await store.unknownAncestors());
  if (!pack.namesReady) await store.namesReady(packId);
  return failed.size;
}

/** A photo that keeps failing may be off iNaturalist, or at a new address. Returns whether any was. */
async function dropGonePhotos(store: Store, api: Api, packId: string, failing: Set<number>): Promise<boolean> {
  const records = (await store.observations(packId)).filter((o) => o.photos.some((p) => failing.has(p.id)));
  if (records.length === 0) return false;
  const live = await api.observations(records.map((o) => o.id)).catch(() => null);
  if (!live) return false;
  const changed = records.flatMap((o) => {
    const now = live.get(o.id);
    if (now === 'unreadable') return [];
    const photos = now?.photos ?? o.photos.filter((p) => !failing.has(p.id));
    return JSON.stringify(photos) === JSON.stringify(o.photos) ? [] : [{ uuid: o.uuid, photos }];
  });
  if (changed.length > 0) await store.replacePhotos(changed);
  return changed.length > 0;
}

/** Removes one feed, or every feed for null. Names still to send and practice answers stay. */
export async function removePack(store: Store, files: PhotoFiles, packId: string | null) {
  await discard(store, files, await store.removePack(packId));
}

async function discard(store: Store, files: PhotoFiles, uris: string[]) {
  // First forgotten, then deleted, so the store never counts on a file that is gone.
  await store.forgetPhotos(uris);
  await Promise.allSettled(uris.map((uri) => files.remove(uri)));
}
