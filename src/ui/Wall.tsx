import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';
import { text } from '../text';
import { speciesPicture, type Species } from './home';
import { T } from './primitives';
import { nameBeside, plainName } from './TaxonName';
import { space, useLayout, useTheme } from './theme';

/** Species in photos, faint until they were matched once. `among` holds every species on the screen, to tell two with one common name apart. */
export function Wall({ species, among, met }: { species: Species[]; among: Species[]; met: boolean }) {
  const theme = useTheme();
  const { beside, stack } = useLayout();
  const width = `${100 / (beside ? 6 : stack ? 2 : 3)}%` as const;
  const nameOf = ({ taxon }: Species) =>
    nameBeside(taxon, among.find((o) => o.taxon.id !== taxon.id && plainName(o.taxon) === plainName(taxon))?.taxon ?? null);
  return (
    <View style={styles.wall} testID={met ? 'met' : 'wall'}>
      {species.map((s) => (
        <View
          key={s.taxon.id} style={[styles.cell, { width }]} accessible
          accessibilityLabel={(met ? text.home.matchedLabel : text.home.unmatchedLabel)(nameOf(s))}
        >
          <View style={[styles.photo, { backgroundColor: theme.tint }]}>
            <Image
              source={speciesPicture(s)} style={[StyleSheet.absoluteFill, !met && styles.faint]}
              contentFit="cover" recyclingKey={String(s.taxon.id)} accessible={false} accessibilityLabel=""
            />
          </View>
          <T as="small" tone={met ? 'ink' : 'quiet'} style={styles.name}>{nameOf(s)}</T>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wall: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -1, rowGap: space.m },
  cell: { paddingHorizontal: 1, gap: space.xs },
  photo: { aspectRatio: 1, overflow: 'hidden' },
  faint: { opacity: 0.3 },
  name: { paddingHorizontal: space.s },
});
