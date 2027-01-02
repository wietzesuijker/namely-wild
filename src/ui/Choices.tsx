import { Image } from 'expo-image';
import { Pressable, StyleSheet, View } from 'react-native';
import type { Question } from '../core/question';
import type { Photo, Taxon } from '../core/types';
import { focus, type Picture } from './questions';
import { T } from './primitives';
import { plainName, spoken } from './TaxonName';
import { font, space, useLayout, useTheme } from './theme';

/** From here on the photos go small beside the names, so that the record stays on the screen with them. Next to the record there is room. */
const MANY = 6;

/** The species to pick from, each with a photo of it, in cells that fill what the record leaves free. */
export function Choices({ choices, picture, onPick }: {
  choices: Question['choices']; picture: (photo: Photo, size: 'medium' | 'large') => Picture; onPick: (taxon: Taxon, tap: { timeStamp: number }) => void;
}) {
  const theme = useTheme();
  const { stack, beside, short } = useLayout();
  const many = stack || (!beside && choices.length >= MANY);
  // A phone on its side has no height for two photos above each other.
  const basis = stack || (beside && !short && choices.length === 2) ? '100%' : beside && choices.length >= MANY ? '30%' : '46%';
  return (
    <View style={styles.grid}>
      {choices.map(({ taxon, photo }) => (
        <Pressable
          key={taxon.id} accessibilityRole="button" testID={`choice-${taxon.id}`}
          accessibilityLabel={`${plainName(taxon)}${taxon.common ? `, ${taxon.name}` : ''}`}
          onPress={(tap) => onPick(taxon, tap)}
          {...spoken(taxon)}
          style={({ pressed }) => [
            styles.choice, many && styles.row, { flexBasis: basis, backgroundColor: pressed ? theme.press : theme.tint },
          ]}
        >
          {photo ? (
            <Image
              source={picture(photo, beside ? 'large' : 'medium')} contentFit="cover" contentPosition={focus(photo)} cachePolicy="memory" accessible={false} accessibilityLabel=""
              style={many ? styles.thumb : styles.large}
            />
          ) : null}
          <View style={[styles.name, many && styles.beside]}>
            <T as="strong" android_hyphenationFrequency="full" {...spoken(taxon)}>{plainName(taxon)}</T>
            {taxon.common ? <T as="small" tone="quiet" style={{ fontFamily: font.italic }}>{taxon.name}</T> : null}
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexGrow: 1, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'stretch', gap: 2 },
  choice: { flexGrow: 1, flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
  large: { width: '100%', flexGrow: 1, minHeight: 88 },
  // Room for "Woodpecker" in one piece on a phone 360 wide.
  thumb: { width: 64, height: 84 },
  name: { flexShrink: 1, minHeight: 48, paddingHorizontal: space.m, paddingVertical: space.s, justifyContent: 'center' },
  beside: { paddingHorizontal: space.s },
});
