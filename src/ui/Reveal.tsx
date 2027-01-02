import { Image } from 'expo-image';
import { useEffect } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { cubicBezier, useReducedMotion } from 'react-native-reanimated';
import type { Asked } from '../core/round';
import { credit } from '../core/photo';
import type { ChecklistEntry, Photo } from '../core/types';
import { text } from '../text';
import { focus, type Picture } from './questions';
import { T } from './primitives';
import { nameBeside, plainName, TaxonName } from './TaxonName';
import { space, useLayout } from './theme';

/** A keyframe given as `entering` would keep the size it had on the web, also after the phone is turned. */
const rise = {
  animationName: { from: { transform: [{ translateY: 56 }] }, to: { transform: [{ translateY: 0 }] } },
  animationDuration: 280, animationTimingFunction: cubicBezier(0.2, 0.9, 0.25, 1),
} as const;

type Pictures = (photo: Photo, size: 'medium' | 'large') => Picture;

/** People whose name for the record is this species or something finer. */
const namedBy = ({ question: { observation, species } }: Asked) =>
  new Set(observation.identifications
    .filter((i) => i.current && (i.taxon.id === species.id || i.taxon.ancestors.includes(species.id)))
    .map((i) => i.login)).size;

export const verdict = ({ question, pick, matched }: Asked) =>
  (matched ? text.round.yes : text.round.thisIs)(nameBeside(question.species, matched ? null : pick));

/** What the answer was, with the species it is next to the one that was picked or could have been, both at the same size. */
export function Reveal({ asked, picture }: { asked: Asked; picture: Pictures }) {
  const { question, pick, matched } = asked;
  const { beside, stack } = useLayout();
  const { width } = useWindowDimensions();
  const still = useReducedMotion();
  const said = verdict(asked);
  useEffect(() => {
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(said);
  }, [said]);
  const { species, choices } = question;
  const other = pick && !matched ? pick : choices.find((c) => c.taxon.id !== species.id)?.taxon;
  // In the order of the question, so that neither species changes sides.
  const pair = choices.filter(({ taxon }) => taxon.id === species.id || taxon.id === other?.id);
  const people = namedBy(asked);
  const community = people > 0 ? text.round.people(people) : text.round.itsName;
  return (
    <View accessibilityLiveRegion="polite" testID="reveal" style={styles.reveal}>
      <View style={styles.words}>
        <T as="title">{said}</T>
        <T>{community}</T>
      </View>
      <Animated.View style={[styles.pair, !still && rise]}>
        {stack ? pair.map((entry) => (
          <View key={entry.taxon.id}><Look entry={entry} picture={picture} /><Caption entry={entry} /></View>
        )) : (
          <>
            <View style={[styles.row, styles.looks, { maxHeight: width * (beside ? 0.36 : 0.8) }]}>{pair.map((entry) => <Look key={entry.taxon.id} entry={entry} picture={picture} />)}</View>
            <View style={styles.row}>{pair.map((entry) => <View key={entry.taxon.id} style={styles.half}><Caption entry={entry} /></View>)}</View>
          </>
        )}
      </Animated.View>
    </View>
  );
}

/** Takes the height that the words leave free, so that both names stay on the screen with the photos. */
function Look({ entry: { taxon, photo }, picture }: { entry: ChecklistEntry; picture: Pictures }) {
  const { beside, stack } = useLayout();
  const size = stack ? styles.tall : styles.half;
  return photo ? (
    <Image
      source={picture(photo, beside ? 'large' : 'medium')} style={size}
      contentFit="cover" contentPosition={focus(photo)} cachePolicy="memory" accessibilityLabel={text.round.anotherPhoto(plainName(taxon))}
    />
  ) : stack ? null : <View style={size} />;
}

function Caption({ entry: { taxon, photo } }: { entry: ChecklistEntry }) {
  return (
    <View style={styles.caption}>
      <TaxonName taxon={taxon} large />
      {photo ? <T as="small" tone="quiet">{credit(photo)}</T> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  reveal: { flexGrow: 1, gap: space.m },
  words: { paddingHorizontal: space.l, gap: space.xs },
  pair: { flexGrow: 1 },
  row: { flexDirection: 'row', gap: 2 },
  looks: { flexGrow: 1, minHeight: 120 },
  half: { flex: 1 },
  tall: { width: '100%', height: 240 },
  caption: { paddingHorizontal: space.l, paddingVertical: space.m, gap: 2 },
});
