import { photoUrl } from '../core/photo';
import type { Question } from '../core/question';
import type { Observation, Photo, Taxon } from '../core/types';
import type { Pack } from '../db/packs';
import type { DecisionRecord, Store, WantedPhoto } from '../db/store';
import { openPhoto } from '../platform/photos';
import { FEW } from '../sync/ahead';
import { starterFor } from './language';
import { firstQuestion, type Picture } from './questions';

/** What Home opens on. `practise` goes on with a round, `name` with the records of a feed that wait for a name. */
export type Hero =
  | { kind: 'practise'; pack: Pack | null; question: Question }
  | { kind: 'name'; pack: Pack; observation: Observation };

export type Species = { taxon: Taxon; photo: Photo | null; uri: string | null };

export type HomeState = {
  hero: Hero | null;
  /** `lacks` is what the next few records still need to show, whatever the connection. */
  feeds: { pack: Pack; photos: string[]; lacks: WantedPhoto[] }[];
  /** The species matched in rounds, the latest first, as far as a photo of them is here. `matched` counts them all. */
  met: Species[];
  matched: number;
  /** Not matched yet: the species around the newest feed, or those of the first round, the commonest first. */
  toMeet: Species[];
  speciesNear: boolean;
  /** Names given that are still on this phone. */
  ready: DecisionRecord[];
  /** How many of them wait for another look instead. */
  held: number;
  /** Being sent right now. `sent` counts them too. */
  sending: number;
  sent: number;
  /** Nothing was ever done here, so the app opens on the first round instead. */
  fresh: boolean;
};

/** One row of large photos on a wide phone, and no more than someone wants to scroll past. */
const STRIP = 8;
const WALL = 12;

const starterSpecies = async (store: Store): Promise<Species[]> => {
  const { questions } = await starterFor(store);
  return [...new Map(
    questions.flatMap((q) => q.choices).map(({ taxon, photo }) => [taxon.id, { taxon, photo, uri: null }]),
  ).values()];
};

async function heroOf(store: Store, packs: Pack[]): Promise<Hero | null> {
  for (const pack of packs) {
    if (pack.decided >= pack.total) continue;
    if (pack.kind === 'practice') {
      const question = await firstQuestion(store, pack.id);
      if (question) return { kind: 'practise', pack, question };
      continue;
    }
    const [records, decisions] = await Promise.all([store.observations(pack.id), store.packDecisions(pack.id)]);
    const done = new Set(decisions.map((d) => d.observation.uuid));
    // A record whose photos are gone has nothing to lead the page with.
    const observation = records.find((o) => !done.has(o.uuid) && o.photos?.length);
    if (observation) return { kind: 'name', pack, observation };
  }
  const question = await firstQuestion(store);
  return question && { kind: 'practise', pack: null, question };
}

async function speciesAround(store: Store, hero: Hero | null): Promise<Species[] | null> {
  const uuid = hero?.pack && (hero.kind === 'name' ? hero.observation.uuid : hero.question.observation.uuid);
  const near = uuid ? await store.nearby(uuid) : null;
  return near && near.species.length > 1 ? near.species : null;
}

export async function loadHome(store: Store): Promise<HomeState> {
  const [packs, ready, tally, practised, welcomed] = await Promise.all([
    store.packs(), store.pending(), store.decisionTally(), store.practiceSpecies(), store.setting('welcomed'),
  ]);
  const hero = await heroOf(store, packs);
  const first = hero && (hero.kind === 'name' ? hero.observation : hero.question.observation).photos[0];
  const leads = first && (await store.photoUris()).get(first.id);
  const met = practised.map((p) => p.taxon.id);
  const [near, starter, seen, feeds] = await Promise.all([
    speciesAround(store, hero), starterSpecies(store), store.references(met),
    Promise.all(packs.map(async (pack) => ({
      pack, photos: (await store.packPhotos(pack.id, STRIP + 1)).filter((uri) => uri !== leads).slice(0, STRIP), lacks: await store.missingPhotos(pack.id, FEW),
    }))),
  ]);
  const held = tally.held ?? 0;
  const sending = tally.sending ?? 0;
  const sent = (tally.sent ?? 0) + sending;
  return {
    hero, ready, held, sending, sent,
    met: met.flatMap((id) => seen.get(id) ?? starter.find((s) => s.taxon.id === id) ?? []).slice(0, WALL), matched: met.length,
    toMeet: (near ?? starter).filter((s) => !met.includes(s.taxon.id)).slice(0, WALL), speciesNear: near !== null,
    feeds,
    fresh: welcomed === null && packs.length + practised.length + ready.length + held + sent === 0,
  };
}

/** A small picture of a species, from this phone if it is there. */
export const speciesPicture = ({ photo, uri }: Species): Picture | null =>
  (uri && openPhoto(uri)) || (photo && photoUrl(photo, 'small'));
