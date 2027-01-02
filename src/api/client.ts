import type { z } from 'zod';
import {
  checklistPage, countPage, FIELDS, identified, mePage, observation, observationsPage, packPage, placesPage, taxaPage,
  taxonPhotosPage,
} from './parse';
import {
  checklistParams, observationParams, waitingParams, type Held, type PackFilter, type PackKind,
} from '../core/filter';
import type { Language } from '../core/language';
import { AGENT } from '../platform/agent';
import type { ChecklistEntry, Decision, Observation, Photo, Position } from '../core/types';

const BASE = 'https://api.inaturalist.org/v2';
const TIMEOUT_MS = 20_000;
/** Counting the species of all iNaturalist takes 5 to 20 seconds when the answer is not in its cache. */
const COUNT_TIMEOUT_MS = 60_000;
/** A name waits for this count, and the record read before it must still be fresh when the name goes. */
const NEAR_TIMEOUT_MS = 8_000;
/** iNaturalist asks clients to stay near 60 requests a minute. */
const MIN_GAP_MS = 1_000;
/** The most species iNaturalist answers for with all their photos. */
const PHOTOS_PER_REQUEST = 30;
/** Observations are otherwise served from caches for five minutes, which hides names given since. */
const FRESH = { ttl: '-1' };

export type Reportable = 'Observation' | 'Photo' | 'Comment' | 'Identification' | 'User';

export type ApiErrorKind = 'offline' | 'auth' | 'busy' | 'rejected' | 'unreadable';

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const kindOf = (status: number): ApiErrorKind =>
  status === 401 ? 'auth' : status === 408 || status === 429 || status >= 500 ? 'busy' : 'rejected';

/** One request, with every way it can go wrong turned into an ApiError. */
export async function request(
  url: string, init: RequestInit, doFetch: typeof fetch = fetch, timeout = TIMEOUT_MS,
): Promise<unknown> {
  const abort = new AbortController();
  const limit = () => setTimeout(() => abort.abort(), timeout);
  let timer = limit();
  try {
    const res = await doFetch(url, { ...init, cache: 'no-store', headers: { ...AGENT, ...init.headers }, signal: abort.signal });
    // Opening a connection can take most of the limit on a weak signal, so an answer that has begun gets its own.
    clearTimeout(timer);
    timer = limit();
    const text = await res.text();
    if (!res.ok) throw new ApiError(kindOf(res.status), text.slice(0, 300), res.status);
    return text ? JSON.parse(text) : null;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof SyntaxError) throw new ApiError('unreadable', e.message);
    throw new ApiError('offline', e instanceof Error ? e.message : String(e), abort.signal.aborted ? 408 : 0);
  } finally {
    clearTimeout(timer);
  }
}

type Options = {
  fetch?: typeof fetch;
  /** The sign-in of whoever is signed in now. With `as`, only the one of that account. */
  token?: (as?: string) => Promise<string | null>;
  /** The language for the names of species. */
  locale?: () => Promise<Language>;
  gapMs?: number;
};

export type Api = ReturnType<typeof createApi>;

/** Notes on every taxon in an answer, before it is read, which language its name was asked for in. */
function markLanguage(value: unknown, language: Language) {
  if (typeof value !== 'object' || value === null) return;
  if ('rank_level' in value) Object.assign(value, { language });
  for (const inner of Object.values(value)) markLanguage(inner, language);
}

export function createApi({ fetch: doFetch = fetch, token, locale = async () => 'en', gapMs = MIN_GAP_MS }: Options = {}) {
  let slot = Promise.resolve();
  const takeSlot = () => {
    const mine = slot;
    slot = mine.then(() => new Promise((r) => setTimeout(r, gapMs)));
    return mine;
  };

  async function call(
    method: 'GET' | 'POST', path: string, body?: unknown, onRequest?: () => void, timeout?: number, as?: string,
  ): Promise<unknown> {
    await takeSlot();
    const jwt = await token?.(as);
    onRequest?.();
    return request(BASE + path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(jwt ? { Authorization: jwt } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }, doFetch, timeout);
  }

  async function get<T extends z.ZodType>(
    schema: T, path: string, params: Record<string, string>, timeout?: number, only?: Language,
  ): Promise<z.output<T>> {
    const language = only ?? (await locale());
    const query = new URLSearchParams({ ...params, locale: language }).toString();
    const answer = await call('GET', `${path}?${query}`, undefined, undefined, timeout);
    if (language !== 'en') markLanguage(answer, language);
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new ApiError('unreadable', parsed.error.message);
    return parsed.data;
  }

  /** Species without an open licence on their main photo, and the one to show instead. Records near each other share most of them. */
  const instead = new Map<number, Photo | null>();

  async function withPhotos(entries: ChecklistEntry[], all: boolean): Promise<ChecklistEntry[]> {
    const ask = entries.filter((e) => !e.photo && !instead.has(e.taxon.id)).slice(0, PHOTOS_PER_REQUEST).map((e) => e.taxon.id);
    if (ask.length > 0) {
      try {
        const page = await get(taxonPhotosPage, `/taxa/${ask.join(',')}`, { fields: FIELDS.taxonPhotos });
        for (const id of ask) instead.set(id, page.results.find((t) => t.id === id)?.photo ?? null);
      } catch (e) {
        if (e instanceof ApiError && (e.kind === 'rejected' || e.kind === 'unreadable')) for (const id of ask) instead.set(id, null);
        // After a fault on their side the species are still worth having. Without a connection, or when asked to slow down, it is no use to go on.
        else if (all || !(e instanceof ApiError) || !(e.status === 408 || e.status >= 500)) throw e;
      }
    }
    if (all && ask.length === PHOTOS_PER_REQUEST) return withPhotos(entries, all);
    return entries.map((e) => (e.photo ? e : { ...e, photo: instead.get(e.taxon.id) ?? null }));
  }

  return {
    /** The next records of a feed, after the ones it holds, and whether they are the last. */
    async pack(filter: PackFilter, size: number, signedIn: boolean, kind: PackKind = 'identify', held: Held | null = null) {
      const page = await get(packPage, '/observations', {
        ...FRESH, ...observationParams(filter, signedIn, kind, held), per_page: String(size), fields: FIELDS.observation,
      });
      // Counted there, because a record that cannot be read is missing from the results.
      return { found: page.results, ended: page.total_results <= size };
    },
    /** By id. One that is missing is no longer on iNaturalist. */
    async observations(ids: number[]): Promise<Map<number, Observation | 'unreadable'>> {
      const page = await get(observationsPage, '/observations', {
        ...FRESH, id: ids.join(','), per_page: String(ids.length), fields: FIELDS.observation,
      });
      return new Map(page.results.map((raw) => [raw.id, observation.safeParse(raw).data ?? 'unreadable']));
    },
    async checklist(filter: PackFilter) {
      const page = await get(checklistPage, '/observations/species_counts', {
        ...checklistParams(filter), per_page: '500', fields: FIELDS.checklist,
      }, COUNT_TIMEOUT_MS);
      return page.results;
    },
    /**
     * The species recorded most often around a position, within a taxon if one is given. With `all`, a fault that leaves
     * some without the photo they may have is thrown.
     */
    async nearby(at: Position, taxonId: number | null, radiusKm: number, all = false) {
      const page = await get(checklistPage, '/observations/species_counts', {
        lat: String(at.lat), lng: String(at.lng), radius: String(radiusKm),
        ...(taxonId === null ? {} : { taxon_id: String(taxonId) }), per_page: '50', fields: FIELDS.checklist,
      });
      return withPhotos(page.results, all);
    },
    /** How many confirmed records there are of a taxon around a position. */
    async confirmedNear(at: Position, taxonId: number, radiusKm: number): Promise<number> {
      return (await get(countPage, '/observations', {
        taxon_id: String(taxonId), lat: String(at.lat), lng: String(at.lng), radius: String(radiusKm),
        quality_grade: 'research', per_page: '0',
      }, NEAR_TIMEOUT_MS)).total_results;
    },
    /** How many records need a name in a scope. Served from iNaturalist's caches, so it can be minutes old. */
    async waiting(filter: PackFilter): Promise<number> {
      return (await get(countPage, '/observations', { ...waitingParams(filter), per_page: '0' })).total_results;
    },
    /** In `language`, or else in the one that is asked for at that moment. */
    async taxa(ids: number[], language?: Language) {
      const page = await get(taxaPage, '/taxa', {
        id: ids.join(','), per_page: String(ids.length), fields: FIELDS.taxon,
      }, undefined, language);
      return page.results;
    },
    async searchTaxa(q: string) {
      const page = await get(taxaPage, '/taxa/autocomplete', {
        q, per_page: '20', fields: FIELDS.taxon,
      });
      return page.results;
    },
    async searchPlaces(q: string) {
      const page = await get(placesPage, '/search', {
        q, sources: 'places', per_page: '10', fields: FIELDS.place,
      });
      return page.results.flatMap((r) =>
        r.place ? [{ id: r.place.id, label: r.place.display_name }] : [],
      );
    },
    /** Tells iNaturalist's curators about something, in public. `reason` is one of theirs, or the person's own words. */
    async report(type: Reportable, id: number, reason: string, as: string) {
      await call('POST', '/flags', { flag: { flaggable_type: type, flaggable_id: id, flag: reason } }, undefined, undefined, as);
    },
    async me() {
      const page = await get(mePage, '/users/me', { fields: FIELDS.me });
      const user = page.results[0];
      if (!user) throw new ApiError('auth', 'No user for this sign-in');
      return user;
    },
    /**
     * The new identification, if the answer has its uuid. `asSent` is false when iNaturalist saved another name
     * in place of the one sent, as it does for an inactive one.
     * `onPost` runs right before the request leaves, after any wait. If it throws, nothing is sent.
     */
    async send(
      observationUuid: string, decision: Decision, onPost?: () => void, as?: string,
    ): Promise<{ uuid: string; asSent: boolean } | null> {
      if (decision.kind === 'pass') {
        await call('POST', `/observations/${observationUuid}/review`, undefined, onPost, undefined, as);
        return null;
      }
      const answer = await call('POST', '/identifications', {
        fields: { id: true, uuid: true, taxon: { id: true } },
        identification: {
          observation_id: observationUuid,
          taxon_id: decision.taxon.id,
          ...(decision.disagreement === null ? {} : { disagreement: decision.disagreement }),
          ...(decision.body ? { body: decision.body } : {}),
        },
      }, onPost, undefined, as);
      // A network's own sign-in page can answer 200 as well.
      const posted = identified.safeParse(answer).data?.results[0];
      if (!posted) throw new ApiError('unreadable', 'No identification in the answer');
      return posted.uuid ? { uuid: posted.uuid, asSent: posted.taxon?.id === decision.taxon.id } : null;
    },
  };
}
