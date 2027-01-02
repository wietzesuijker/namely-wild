import { lookupTaxon, shortlist, SHORTLIST } from '../../src/core/nearby';
import { matches, speciesOf } from '../../src/core/practice';
import type { ChecklistEntry, Taxon } from '../../src/core/types';
import { germanica, insects, vespidae, vespula, vulgaris } from './helpers';

const subspecies: Taxon = { ...germanica, id: 99, rank: 'subspecies', rankLevel: 5, ancestors: [...germanica.ancestors, germanica.id] };
const entry = (taxon: Taxon, count: number, photo = true): ChecklistEntry =>
  ({ taxon, count, photo: photo ? { id: taxon.id, template: 't', attribution: '' } : null });
const other = (id: number): Taxon => ({ ...vulgaris, id });

test.each([
  ['nothing', null, null],
  ['an order', insects, insects.id],
  ['a family', vespidae, vespidae.id],
  ['a genus', vespula, vespidae.id],
  ['a species', germanica, vespidae.id],
])('species near a record named as %s are looked for in its family or above', (_, taxon, within) => {
  expect(lookupTaxon(taxon, [vespula, insects, vespidae])).toBe(within);
});

test('a name whose family is not known is looked for without one', () => {
  expect(lookupTaxon(germanica, [vespula])).toBeNull();
});

test('the shortlist is the commonest species that have a photo', () => {
  const found = [entry(germanica, 50), entry(vulgaris, 40, false), ...Array.from({ length: 12 }, (_, i) => entry(other(100 + i), 30 - i))];
  const kept = shortlist(found, 'identify', null)!;
  expect(kept).toHaveLength(SHORTLIST);
  expect(kept.map((e) => e.taxon.id)).not.toContain(vulgaris.id);
});

test('a practice shortlist always holds the species to find, and there is none without it or its photo', () => {
  const found = [...Array.from({ length: 12 }, (_, i) => entry(other(100 + i), 30 - i)), entry(germanica, 1)];
  const kept = shortlist(found, 'practice', germanica)!;
  expect(kept).toHaveLength(SHORTLIST);
  expect(kept.at(-1)!.taxon).toEqual(germanica);
  expect(shortlist(found, 'practice', vulgaris)).toBeNull();
  expect(shortlist([...found.slice(0, -1), entry(germanica, 1, false)], 'practice', germanica)).toBeNull();
});

test('a practice record with fewer than three other species to choose from has no shortlist', () => {
  const genus = entry({ ...vespula, id: 50 }, 90);
  const finer = entry(subspecies, 80);
  const found = [entry(germanica, 9), genus, finer, entry(other(100), 5), entry(other(101), 4)];
  expect(shortlist(found, 'practice', germanica)).toBeNull();
  expect(shortlist([...found, entry(other(102), 3)], 'practice', germanica)!.map((e) => e.taxon.id)).toEqual([4, 100, 101, 102]);
  expect(shortlist(found, 'identify', germanica)).toHaveLength(5);
});

test('a pick matches the name, its species, or a finer name, and nothing else', () => {
  expect(speciesOf(subspecies, [vespula, germanica])).toEqual(germanica);
  expect(speciesOf(germanica, [])).toEqual(germanica);
  expect(matches(germanica, subspecies, germanica)).toBe(true);
  expect(matches(subspecies, subspecies, germanica)).toBe(true);
  expect(matches(subspecies, germanica, germanica)).toBe(true);
  expect(matches(vulgaris, germanica, germanica)).toBe(false);
  expect(matches(vespula, germanica, germanica)).toBe(false);
});
