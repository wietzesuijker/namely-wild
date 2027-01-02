import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ApiError } from '../api/client';
import type { Asked } from '../core/round';
import type { Photo } from '../core/types';
import type { Store } from '../db/store';
import { text } from '../text';
import { useLive } from './app-state';
import { useBegin } from './begin';
import type { Picture } from './questions';
import { Button, T } from './primitives';
import { readyFamily } from './ready';
import { nameBeside, plainName, spoken } from './TaxonName';
import { space, useLayout } from './theme';

/** What a round leads to, then its photos, the missed ones first because those are worth another look. */
export function RoundEnd({ asked, picture, feed, again }: {
  asked: Asked[]; picture: (photo: Photo, size: 'medium') => Picture;
  /** The feed the photos came from, or none for the set inside the app. */
  feed: string | undefined; again: () => void;
}) {
  const router = useRouter();
  const begin = useBegin();
  const { stack } = useLayout();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async (store: Store) => {
    const from = (await store.packs()).find((p) => p.id === feed);
    return { from, family: from ? await readyFamily(store, asked) : null };
  }, [feed, asked]);
  const live = useLive(load);
  if (!live) return null;

  const { from, family } = live;
  const [ready, whatNow] = family ? text.round.family(plainName(family)) : [];
  const matched = asked.filter((a) => a.matched).length;
  const shown = [...asked].sort((a, b) => Number(a.matched) - Number(b.matched));
  const choose = () => router.replace(feed ? '/new' : { pathname: '/new', params: { learn: '1' } });
  const nameFamily = async () => {
    if (!from || !family) return;
    setBusy(true);
    setProblem(null);
    const label = plainName(family);
    try {
      const id = await begin(label, { ...from.filter, group: null, taxon: { id: family.id, label }, order: 'random', focus: 'finish' }, 'identify');
      if (id) router.replace({ pathname: '/pack/[id]', params: { id } });
      else setProblem(text.round.noneWait);
    } catch (e) {
      setProblem(text.couldNot[e instanceof ApiError ? e.kind : 'unsaved']);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.end} testID="round-end">
      <View style={styles.words}>
        <T as={stack ? 'title' : 'display'}>{matched ? text.round.matched(matched, asked.length) : text.round.saw(asked.length)}</T>
        {family ? (
          <T><T as="strong">{ready}</T>{whatNow}</T>
        ) : feed ? (
          <T>{matched < asked.length ? text.round.missed : text.round.noneMissed}</T>
        ) : (
          <T>{text.round.next}</T>
        )}
        {problem ? <T tone="warn" accessibilityRole="alert">{problem}</T> : null}
      </View>
      <View style={styles.actions}>
        {family && problem !== text.round.noneWait ? <Button label={text.round.nameReal} onPress={nameFamily} busy={busy} testID="name-family" /> : null}
        {feed ? <Button label={text.round.eightMore} kind={family ? 'tonal' : 'filled'} onPress={again} testID="eight-more" /> : null}
        {family && problem !== text.round.noneWait ? null : <Button label={feed ? text.round.chooseReal : text.round.chooseGroup} kind={feed ? 'tonal' : 'filled'} onPress={choose} testID="choose-group" />}
      </View>
      <View style={styles.wall}>
        {shown.map((a) => (
          <View key={a.question.observation.uuid} style={styles.tile}>
            <Image
              source={picture(a.question.observation.photos[0]!, 'medium')} style={styles.photo} contentFit="cover" cachePolicy="memory"
              accessibilityLabel={text.round.photoOf(plainName(a.question.species))}
            />
            <View style={styles.label}>
              <T as="strong" {...spoken(a.question.species)}>{nameBeside(a.question.species, a.matched ? null : a.pick)}</T>
              <T as="small" tone="quiet">{a.matched ? text.round.wasMatched : a.pick ? text.names.youSaid(nameBeside(a.pick, a.question.species)) : text.round.youAsked}</T>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  end: { gap: space.xl, paddingTop: space.l },
  words: { gap: space.m, paddingHorizontal: space.l },
  actions: { gap: space.s, paddingHorizontal: space.l },
  wall: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 2, rowGap: space.l },
  tile: { width: '49%', flexGrow: 1, gap: space.s },
  photo: { width: '100%', aspectRatio: 1 },
  label: { paddingHorizontal: space.l },
});
