import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rich } from '../core/colour';
import { choices, nextUp, width } from '../core/learn';
import type { Question } from '../core/question';
import { nextOfSet, ROUND, type Asked } from '../core/round';
import type { Observation, Photo, Taxon } from '../core/types';
import type { Store } from '../db/store';
import { openPhoto } from '../platform/photos';
import { untouched } from '../platform/touch';
import { photoUrl } from '../core/photo';
import { starterColours, starterFocus, starterPhotos } from '../starter';
import { useApp, useLive } from './app-state';
import { GROUP, groupOf } from './Groups';
import { starterFor } from './language';
import { BRAND, useMean } from './theme';

export type Picture = number | string;

/** Where the questions of a round come from: the set inside the app, or a feed on this phone. */
type Source = {
  /** Only reads, because a screen that follows the store asks it again after every write. */
  start(store: Store): Promise<Asked[]>;
  next(store: Store, asked: Asked[]): Promise<Question | null>;
};

const starter: Source = {
  /** The answers given before the app was closed, so the first round goes on where it was. */
  async start(store) {
    const { questions, again } = await starterFor(store);
    const asked: Asked[] = [];
    for (;;) {
      const question = nextOfSet(questions, again, asked);
      const given = question && (await store.practiceAnswer(question.observation.uuid));
      if (!question || !given) return asked;
      asked.push({ question, pick: given.pick, matched: given.matched });
    }
  },
  async next(store, asked) {
    const { questions, again } = await starterFor(store);
    return nextOfSet(questions, again, asked);
  },
};

/** How many waiting photos of a feed are looked through for the best next one. */
const AHEAD = 24;
const speciesId = (t: Taxon) => (t.rankLevel < 10 ? (t.ancestors.at(-1) ?? t.id) : t.id);

const feed = (packId: string): Source => ({
  start: async () => [],
  async next(store, asked) {
    if (asked.length >= ROUND) return null;
    const [records, answers] = await Promise.all([store.observations(packId), store.practiceAnswers()]);
    const queue: { species: number; observation: Observation }[] = [];
    for (const observation of records) {
      if (queue.length >= AHEAD) break;
      if (!observation.taxon || (await store.practiceAnswer(observation.uuid))) continue;
      queue.push({ species: speciesId(observation.taxon), observation });
    }
    while (queue.length) {
      const up = nextUp(queue, answers);
      if (!up) return null;
      const near = (await store.nearby(up.observation.uuid))?.species ?? [];
      const truth = near.find((e) => e.taxon.id === up.species || up.observation.taxon!.ancestors.includes(e.taxon.id));
      // Without a picture among pictures, the right answer gives itself away.
      const offered = truth?.photo ? choices(up.observation.uuid, truth, near, width(answers), answers) : [];
      if (truth && offered.length > 1) return { observation: up.observation, species: truth.taxon, choices: offered };
      queue.splice(queue.indexOf(up), 1);
    }
    return null;
  },
});

/** The question a round would open with now, or null when it has none left. */
export async function firstQuestion(store: Store, packId?: string): Promise<Question | null> {
  const source = packId ? feed(packId) : starter;
  return source.next(store, await source.start(store));
}

export type Round = {
  /** Undefined while loading, null when the round is over. */
  question: Question | null | undefined;
  /** The feed is still being filled, so a next question can come. */
  waiting: boolean;
  /** What was answered to `question`, once it was. */
  answer: Asked | null;
  asked: Asked[];
  /** The last answer could not be saved, so it does not count yet. */
  unsaved: boolean;
  pick(taxon: Taxon | null): void;
  next(): void;
  again(): void;
};

export function useRound(packId: string | undefined): Round {
  const { store, practise, filling } = useApp();
  const [state, setState] = useState<{ asked: Asked[]; question: Question | null | undefined; answer: Asked | null }>(
    { asked: [], question: undefined, answer: null },
  );
  const busy = useRef(false);
  const [unsaved, setUnsaved] = useState(false);
  const source = useMemo(() => (packId ? feed(packId) : starter), [packId]);

  /** Counts the rounds played on this screen. Only the first goes on from answers given earlier. */
  const [rounds, setRounds] = useState(0);
  useEffect(() => {
    let gone = false;
    (async () => {
      // With no space to save them, the round still opens.
      if (source === starter) await store.saveTaxa((await starterFor(store)).taxa).catch(() => {});
      const asked = rounds === 0 ? await source.start(store) : [];
      const question = await source.next(store, asked);
      if (!gone) setState({ asked, question, answer: null });
    })();
    return () => { gone = true; };
  }, [source, store, rounds]);

  const { asked, question } = state;
  const waiting = question === null && asked.length < ROUND && packId !== undefined && filling.has(packId);
  useEffect(() => {
    if (!waiting) return;
    const look = async () => {
      const found = await source.next(store, asked);
      await untouched();
      if (found) setState((s) => (s.question === null && s.asked === asked ? { ...s, question: found, answer: null } : s));
    };
    void look();
    return store.subscribe(() => void look());
  }, [waiting, source, store, asked]);

  return {
    ...state, waiting, unsaved,
    async pick(taxon) {
      const { question, answer } = state;
      if (!question || answer || busy.current) return;
      busy.current = true;
      try {
        const result = await practise(question.observation, taxon, question.choices.length);
        const given = { question, pick: taxon, matched: result?.matched ?? false };
        setState((s) => ({ ...s, answer: given, asked: [...s.asked, given] }));
        setUnsaved(false);
      } catch {
        setUnsaved(true);
      } finally {
        busy.current = false;
      }
    },
    async next() {
      const question = await source.next(store, state.asked);
      setState((s) => ({ ...s, question, answer: null }));
    },
    again: () => setRounds((n) => n + 1),
  };
}

/** Finds the picture for a photo: in the app, on this phone, or on the web. Undefined until the store has answered. */
export function usePictures(): ((photo: Photo, size: 'medium' | 'large') => Picture) | undefined {
  const { online } = useApp();
  const load = useCallback(async (s: Store) => ({ large: await s.photoUris(), medium: await s.photoUris('medium') }), []);
  const stored = useLive(load);
  return stored && ((photo, size) => {
    const inApp = starterPhotos[photo.id];
    if (inApp !== undefined) return inApp;
    // A small copy of a photo that should be large is better than none.
    const local = stored[size].get(photo.id) ?? stored.large.get(photo.id) ?? (online ? undefined : stored.medium.get(photo.id));
    return (local && openPhoto(local)) || photoUrl(photo, size);
  });
}

/** The flat colour a photo gives to what stands around it, or its group where the photo cannot be read. The last one stays until the next is known. */
export function useGround(photo: Photo | undefined, picture: Picture | undefined, taxon: Taxon | null | undefined): string {
  const known = photo && starterColours[photo.id];
  const read = useMean(known || typeof picture !== 'string' ? null : picture);
  const mean = known ?? read;
  const [last, setLast] = useState(BRAND);
  const colour = mean ? rich(mean) : mean === null && photo && picture !== undefined ? rich(GROUP[groupOf(taxon)].mean) : last;
  if (colour !== last) setLast(colour);
  return colour;
}

/** Which part of a photo to keep when a cell cuts it. Animals mostly stand with their head in the upper half. */
export const focus = ({ id }: Photo) => {
  const [left, top] = starterFocus[id] ?? [50, 20];
  return { left: `${left}%`, top: `${top}%` } as const;
};
