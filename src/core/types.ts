import type { Language } from './language';

/** `ancestors` runs root first and never contains the taxon itself, whatever the endpoint returned. */
export type Taxon = {
  id: number;
  name: string;
  rank: string;
  rankLevel: number;
  common: string | null;
  /** The language that `common` was asked for in. Absent means English. */
  language?: Language;
  ancestors: number[];
};

export type Photo = {
  id: number;
  /** URL with the size segment left as `{size}`. */
  template: string;
  attribution: string;
};

export type Position = { lat: number; lng: number };

export type PhotoSize = 'small' | 'medium' | 'large' | 'original';

/** One species recorded in a pack's area, or near one record. `photo` shows what it looks like, when one may be kept. */
export type ChecklistEntry = { taxon: Taxon; count: number; photo: Photo | null };

export type Identification = {
  /** `id` and `userId` are missing from records stored by early builds. */
  id?: number;
  userId?: number;
  uuid: string;
  login: string;
  taxon: Taxon;
  current: boolean;
  disagreement: boolean;
  /** Chosen from the names that iNaturalist's image model offered. Missing from records stored by early builds. */
  suggested?: boolean;
  createdAt: string;
  body: string | null;
};

/** `id` and `userId` are missing from records stored by early builds. */
export type Comment = { id?: number; userId?: number; uuid: string; login: string; createdAt: string; body: string };

export type Observation = {
  id: number;
  uuid: string;
  observedOn: string | null;
  place: string | null;
  /** True when the public position is blurred. */
  obscured: boolean;
  notes: string | null;
  observer: string;
  /** Missing from records stored by early builds. */
  observerId?: number;
  grade: 'casual' | 'needs_id' | 'research';
  /** The taxon new IDs are compared with. See `comparisonTaxon` in api/parse.ts. */
  taxon: Taxon | null;
  photos: Photo[];
  identifications: Identification[];
  /** The public position, which is blurred when `obscured`. Missing from records stored by early builds. */
  location?: Position | null;
  /** The record's own licence, such as "cc-by-nc", or null when all rights are reserved. Missing from early builds. */
  licence?: string | null;
  /** Missing from packs downloaded by early builds. */
  comments?: Comment[];
  /** Marked as showing what an animal left behind, such as a track, and not the animal. Missing from early builds. */
  signOnly?: boolean;
};

export type Decision =
  | {
      kind: 'identify';
      taxon: Taxon;
      /** Set only when the taxon is an ancestor of the observation's taxon: is the finer name wrong? */
      disagreement: boolean | null;
      body: string | null;
      /** Kept after the app said that there is no confirmed record of it near there. */
      farIsRight?: true;
    }
  | { kind: 'pass' };

/** What the identifier had in front of them when they decided. */
export type Seen = {
  taxonId: number | null;
  identifications: string[];
  /** Names that were already withdrawn. Missing from decisions made in early builds. */
  withdrawn?: string[];
  /** The latest name sent from here, by any account. A screen or a download can hold an older copy of the record, without it. */
  sent?: { uuid: string; at: number };
  photos: number[];
};

export type HoldReason =
  | 'gone'
  | 'photos-changed'
  | 'own-id-differs'
  | 'withdrawn'
  | 'contradicted'
  | 'refined'
  | 'far'
  | 'rejected'
  | 'unreadable';

export type DecisionState = 'pending' | 'sending' | 'sent' | 'held';
