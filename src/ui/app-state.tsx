import { NetworkStateType, useNetworkState } from 'expo-network';
import {
  createContext, use, useCallback, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { ApiError, createApi, type Api } from '../api/client';
import { apiToken, signedInAs, signIn, signOut } from '../api/session';
import { maskedSince } from '../core/hidden';
import type { Decision, Observation, Taxon } from '../core/types';
import type { DecisionRecord, Store } from '../db/store';
import { photoFiles as files } from '../platform/photos';
import { untouched } from '../platform/touch';
import { cameWithinReach, timed } from '../sync/ahead';
import { fillPack, removePack, runsLow, wantsFill } from '../sync/download';
import { readAgain } from '../sync/fresh';
import { readResults } from '../sync/results';
import type { SyncResult } from '../sync/sync';
import { text } from '../text';
import { namesIn, useOneLanguage } from './language';
import { usePhotosAhead } from './photos-ahead';
import { RETRY_MAX_MS, RETRY_MS, useSending } from './sending';

/** `feed` is the one that was open and offers the Undo, null when none was. */
type LastDecision = { uuid: string; decision: Decision; replaced: DecisionRecord | null; feed: string | null };

export type AppState = {
  store: Store;
  api: Api;
  online: boolean;
  login: string | null;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  filling: ReadonlySet<string>;
  /** Fetches what a feed lacks. The app does so by itself when a feed runs low, this is for a new feed or a retry. */
  fill(packId: string): Promise<void>;
  /** Reads the records of an open feed again when the last time is a while ago, and then fills it. `onScreen` is the one that stays. */
  freshen: (packId: string, onScreen: () => string) => Promise<void>;
  remove(packId: string): Promise<void>;
  /** Removes every feed and its photos. Names still to send, practice answers and what became of the sent names stay. */
  clear(): Promise<void>;
  /** Whether names are being sent, by themselves or because they pressed Send. */
  sending: boolean;
  pressed: boolean;
  /** How the last send they pressed for ended. */
  lastSend: SyncResult | null;
  /** Sends every name, also those that wait for this press. */
  send(): Promise<void>;
  /** The latest answer can no longer be undone here, so it may go. Call it when they leave the place to undo it. */
  release: () => void;
  /** Call it while a feed with Undo is open. What it returns closes that again, and lets the last name go. */
  naming: (feed: string) => () => void;
  /** Asks what became of the sent names, except those read in the last hour. The app does so by itself when it opens and after a send. */
  readResults(): Promise<void>;
  last: LastDecision | null;
  /** The latest decision or undo, if it was not taken. */
  refused: { uuid: string; why: keyof typeof text.refused } | null;
  /** False when it was not taken, with the reason in `refused`. */
  decide(observation: Observation, decision: Decision): Promise<boolean>;
  undo(): Promise<void>;
  /** A practice answer: the pick, or null for "show me", out of so many choices. Null when the record has no name to find. */
  practise(observation: Observation, pick: Taxon | null, choices: number): Promise<{ matched: boolean; species: Taxon } | null>;
  /** Takes back any decision that is not sent. */
  drop(uuid: string): Promise<boolean>;
};


const photoFiles = timed(files);
const Context = createContext<AppState | null>(null);

export const useApp = () => {
  const app = use(Context);
  if (!app) throw new Error('useApp outside AppProvider');
  return app;
};

/**
 * Runs a store query, and again after writes. Pass a memoised query.
 * Writes that land during a run share the next one, so a download full of them cannot hold results back.
 */
export function useLive<T>(query: (store: Store) => Promise<T>): T | undefined {
  const { store } = useApp();
  const [value, setValue] = useState<T>();
  const [failed, setFailed] = useState<Error>();
  useEffect(() => {
    let current = true;
    let running = false;
    let stale = false;
    const run = async () => {
      stale = true;
      if (running) return;
      running = true;
      while (stale && current) {
        stale = false;
        const next = await query(store);
        await untouched();
        if (current) setValue(next);
      }
      running = false;
    };
    const live = () => void run().catch((e: unknown) => {
      running = false;
      if (current) setFailed(e instanceof Error ? e : new Error(String(e)));
    });
    live();
    const stop = store.subscribe(live);
    return () => {
      current = false;
      stop();
    };
  }, [store, query]);
  if (failed) throw failed;
  return value;
}

/** The latest sent names and what became of them, in the order to show them in. Undefined until loaded. */
export const useSentNames = () => useLive(sentNames);
const sentNames = async (store: Store) => {
  const [names, hidden] = await Promise.all([store.sentNames(), store.hidden()]);
  return names.map((n) => ({ ...n, result: maskedSince(n.result, hidden, text.record.someoneHidden) }));
};
/** Whether an unsent name waits for a press of Send. Any other goes by itself. Undefined until loaded. */
export const useWaits = () => {
  const { login } = useApp();
  const asked = useLive(onlyAsked);
  return asked === undefined ? undefined : (d: DecisionRecord) => asked || d.releaseTo === null || d.releaseTo !== login;
};
const onlyAsked = async (store: Store) => (await store.setting('sending')) === 'asked';
/** How many results changed since `store.resultsSeen()` was last called. */
export const useUnseenResults = () => useLive(unseenResults) ?? 0;
const unseenResults = (store: Store) => store.unseenResults();

export function AppProvider({ store, initialLogin, children }: {
  store: Store; initialLogin: string | null; children: ReactNode;
}) {
  const api = useMemo(() => createApi({ token: apiToken, locale: () => namesIn(store) }), [store]);
  const network = useNetworkState();
  // Android calls the internet unreachable when its own check is blocked, which says nothing about iNaturalist.
  const online = network.isConnected !== false;
  const [login, setLogin] = useState(initialLogin);
  const [filling, setFilling] = useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = useState<LastDecision | null>(null);
  const [refused, setRefused] = useState<AppState['refused']>(null);
  const active = useRef(new Set<string>());
  const missed = useRef(new Set<string>());
  const retry = useRef({ timer: null as ReturnType<typeof setTimeout> | null, wait: RETRY_MS });
  const top = useRef((_onlyLow?: boolean, _only?: string) => {});
  const signedIn = login !== null;
  // A browser only says it is online, and that may be over mobile data.
  const cellular = network.type === NetworkStateType.CELLULAR;
  const { chosen, photosAhead } = usePhotosAhead(store, cellular);
  useOneLanguage(store, api, online);

  /** Signs `whose` out. By the time iNaturalist refuses one account, another can be signed in, and that one stays. */
  const leave = useCallback(async (whose: string) => {
    const now = await signedInAs();
    if (now !== null && now !== whose) return false;
    await signOut();
    setLogin(null);
    return true;
  }, []);
  /** What iNaturalist could not answer is asked again later, except when it no longer takes this sign-in. */
  const leaveIfRefused = useCallback(async (e: unknown) => {
    if (e instanceof ApiError && e.kind === 'auth' && login) await leave(login);
  }, [leave, login]);

  const fill = useCallback(async (packId: string) => {
    if (active.current.has(packId)) {
      missed.current.add(packId);
      return;
    }
    active.current.add(packId);
    setFilling(new Set(active.current));
    try {
      await fillPack(store, api, photoFiles, packId, { signedIn, ahead: photosAhead });
      retry.current.wait = RETRY_MS;
    } catch (e) {
      await leaveIfRefused(e);
      // What is missing is recorded in the store. iNaturalist may be busy, so the next try waits, and longer each time.
      const again = retry.current;
      if (again.timer) clearTimeout(again.timer);
      again.timer = setTimeout(() => { again.timer = null; top.current(); }, again.wait);
      again.wait = Math.min(again.wait * 2, RETRY_MAX_MS);
      missed.current.delete(packId);
    } finally {
      await untouched();
      active.current.delete(packId);
      setFilling(new Set(active.current));
    }
    if (missed.current.delete(packId)) top.current(false, packId);
  }, [store, api, signedIn, photosAhead, leaveIfRefused]);

  // Only a decision, the network coming back or a retry starts a fill, never the end of one. So a feed that
  // is exhausted or keeps failing cannot go round in circles. Those that come during a fill start one more after it.
  // A decision only brings more records and the photos of the one that came within reach, and not while a retry
  // is waiting: what failed before is not tried again after every tap.
  useEffect(() => {
    top.current = (onlyLow = false, only) => {
      if (!online || (onlyLow && retry.current.timer)) return;
      void store.packs(only).then((packs) => packs.forEach(async (p) => {
        if (onlyLow ? runsLow(p) || await cameWithinReach(store, p, photosAhead()) : wantsFill(p)) void fill(p.id);
      }));
    };
    top.current();
    const again = retry.current;
    return () => {
      if (again.timer) clearTimeout(again.timer);
      again.timer = null;
    };
  }, [store, online, fill, photosAhead, chosen, cellular]);

  const freshen = useCallback(async (packId: string, onScreen: () => string) => {
    // What is saved stays when iNaturalist cannot answer, and the next opening tries again.
    if (online && await readAgain(store, api, packId, onScreen).catch(() => false)) top.current(false, packId);
  }, [store, api, online]);

  const ended = useCallback(() => setRefused(null), []);
  const { keep, release, landed, ...sends } = useSending({ store, api, login, online, leave, ended });
  const undoFeeds = useRef<string[]>([]);
  const lastNamed = useRef(last);
  useEffect(() => { lastNamed.current = last; }, [last]);
  const naming = useCallback((feed: string) => {
    undoFeeds.current = [...undoFeeds.current, feed];
    // Whoever comes back before it went can undo it again. Another feed does not offer that.
    if (lastNamed.current?.feed === feed) keep(lastNamed.current.uuid);
    return () => {
      undoFeeds.current = undoFeeds.current.filter((open) => open !== feed);
      release();
    };
  }, [keep, release]);

  const look = useCallback(async () => {
    // The last results stay when iNaturalist cannot answer, and the next time reads on.
    if (online && login) await readResults(store, api, login).catch(leaveIfRefused);
  }, [store, api, online, login, leaveIfRefused]);
  useEffect(() => {
    void look();
  }, [look]);
  useEffect(() => {
    if (landed > 0 && online && login) void readResults(store, api, login, true).catch(leaveIfRefused);
  }, [store, api, online, login, landed, leaveIfRefused]);

  const take = async (uuid: string, write: () => Promise<boolean>) => {
    const why = await write().then((done) => (done ? null : 'sending'), () => 'unsaved' as const);
    setRefused(why && { uuid, why });
    return why === null;
  };

  const value: AppState = {
    store, api, online, login, filling, fill, freshen, ...sends, last, refused,
    release, naming,
    async signIn() {
      const login = await signIn();
      if (login) setLogin(login);
    },
    signOut: async () => void (login && (await leave(login))),
    readResults: look,
    remove: (packId) => removePack(store, photoFiles, packId),
    clear: () => removePack(store, photoFiles, null),
    async practise(observation, pick, choices) {
      const answer = await store.practise(observation, pick, choices);
      top.current(true);
      return answer;
    },

    async decide(observation, decision) {
      let replaced: DecisionRecord | null = null;
      const unkeep = keep(observation.uuid);
      const taken = await take(observation.uuid, async () => {
        replaced = await store.decisionFor(observation.uuid);
        const unasked = (await store.setting('sending')) !== 'asked';
        return store.decide(observation, decision, unasked ? login : null);
      });
      if (!taken) {
        unkeep();
        return false;
      }
      // They may have left while it was being saved, and then nobody can undo it.
      const feed = undoFeeds.current.at(-1) ?? null;
      setLast({ uuid: observation.uuid, decision, replaced, feed });
      release(feed && observation.uuid);
      top.current(true);
      return true;
    },
    async undo() {
      if (!last) return;
      const { uuid, replaced } = last;
      if (await take(uuid, () => (replaced ? store.restore(replaced) : store.undo(uuid)))) setLast(null);
    },
    async drop(uuid) {
      const taken = await take(uuid, async () =>
        (await store.undo(uuid)) || (await store.decisionFor(uuid)) === null);
      if (taken && last?.uuid === uuid) setLast(null);
      return taken;
    },
  };
  return <Context value={value}>{children}</Context>;
}
