import type { PackKind } from './filter';
import type { ChecklistEntry, Taxon } from './types';

export const FAMILY = 30;
/** How many species a record is shown next to. */
export const SHORTLIST = 9;

/**
 * The taxon to look for species in around a record: its own down to family, else the family or the nearest
 * known rank above it. Within a genus the list would leave out the lookalikes from the genus next to it.
 */
export function lookupTaxon(taxon: Taxon | null, ancestors: Taxon[]): number | null {
  if (!taxon) return null;
  if (taxon.rankLevel >= FAMILY) return taxon.id;
  const above = ancestors.filter((a) => a.rankLevel >= FAMILY && taxon.ancestors.includes(a.id));
  return above.sort((a, b) => a.rankLevel - b.rankLevel)[0]?.id ?? null;
}

/** With fewer other species than this there is too little to choose from in practice. */
const OTHERS = 3;
const related = (a: Taxon, b: Taxon) => a.id === b.id || a.ancestors.includes(b.id) || b.ancestors.includes(a.id);

/**
 * The commonest species that have a photo. For practice `own` is the species to find: it is always kept, and
 * the others are species that cannot be right as well. Null when it or its photo is missing, or when it
 * has too few others beside it.
 */
export function shortlist(found: ChecklistEntry[], kind: PackKind, own: Taxon | null): ChecklistEntry[] | null {
  const shown = found.filter((e) => e.photo !== null);
  if (kind !== 'practice') return shown.slice(0, SHORTLIST);
  const answer = shown.find((e) => e.taxon.id === own?.id);
  if (!answer) return null;
  const others = shown.filter((e) => e.taxon.rank === 'species' && !related(e.taxon, answer.taxon)).slice(0, SHORTLIST - 1);
  return others.length < OTHERS ? null : [...others, answer].sort((a, b) => b.count - a.count);
}
