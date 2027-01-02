import { Text } from 'react-native';
import type { Taxon } from '../core/types';
import { text, textLanguage } from '../text';
import type { Level, Parts } from '../text/en';
import { T } from './primitives';
import { font } from './theme';

const SPECIES = 10;
const GENUS = 20;
const italic = (t: Taxon) => t.rankLevel > 0 && t.rankLevel <= GENUS;

export const plainName = (t: Taxon) => t.common ?? t.name;

/** Its name beside another species: two of them can share a common name, such as "Guacamaya roja" in Spanish. */
export const nameBeside = (t: Taxon, other: Taxon | null) => (other && plainName(t) === plainName(other) ? t.name : plainName(t));

/** Has a screen reader say a common name as its own language does: `lang` on the web, `accessibilityLanguage` on iOS. */
export function spoken({ common, language = 'en' }: Taxon) {
  // On the web, `lang` alone would turn the layout around for a Hebrew name.
  return common ? { lang: language, dir: 'ltr' as const, accessibilityLanguage: language } : {};
}

/** A sentence with a name in it: "It is one of the Bumble Bees", or "It is in the genus Bombus" when that has no common name. */
export function Among({ taxon, say }: { taxon: Taxon; say: (level: Level) => Parts }) {
  const scientific = taxon.rankLevel > SPECIES && !taxon.common;
  const [before, after] = say(scientific ? { rank: taxon.rank } : taxon.rankLevel > SPECIES ? 'group' : 'species');
  // Only the web marks a part of a sentence. A piece of its own only when it has to be: Safari on iPhone reads each piece apart.
  const foreign = taxon.common && (taxon.language ?? 'en') !== textLanguage;
  const name = scientific ? <Text style={italic(taxon) && { fontFamily: font.semiboldItalic }}>{taxon.name}</Text>
    : foreign ? <Text {...spoken(taxon)}>{taxon.common}</Text> : plainName(taxon);
  return <>{before}{name}{after}</>;
}

export function TaxonName({ taxon, large }: { taxon: Taxon; large?: boolean }) {
  const scientific = (
    <Text style={italic(taxon) ? { fontFamily: taxon.common ? font.italic : font.semiboldItalic } : undefined}>{taxon.name}</Text>
  );
  const rank = taxon.rankLevel === SPECIES ? null : taxon.rank;
  const [before, after] = rank ? text.ranked(rank) : [];
  return (
    <>
      <T as={large ? 'heading' : 'strong'} accessibilityRole="text" {...spoken(taxon)}>{taxon.common ?? scientific}</T>
      {rank || taxon.common ? (
        <T as="small" tone="quiet">
          {taxon.common ? <>{before}{scientific}{after}</> : rank && text.rank(rank)}
        </T>
      ) : null}
    </>
  );
}
