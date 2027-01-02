import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Platform, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ROUND } from '../core/round';
import type { Store } from '../db/store';
import { text } from '../text';
import { useApp, useLive } from '../ui/app-state';
import { Choices } from '../ui/Choices';
import { Search, X } from '../ui/icons';
import { Button, IconButton, T, Empty } from '../ui/primitives';
import { useGround, usePictures, useRound } from '../ui/questions';
import { ToReport } from '../ui/ObservationView';
import { Record } from '../ui/Record';
import { Reveal } from '../ui/Reveal';
import { RoundEnd } from '../ui/RoundEnd';
import { Stand } from '../ui/Stand';
import { askFor } from '../ui/words';
import { BRAND, space, useLayout, useTheme } from '../ui/theme';

const whoIsHidden = (store: Store) => store.hidden();

/** Eight photos, each with a few species to pick from, and after every pick what it is. */
export default function RoundScreen() {
  const { feed } = useLocalSearchParams<{ feed?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { beside, short } = useLayout();
  const picture = usePictures();
  const { question, waiting, answer, asked, unsaved, pick, next, again } = useRound(feed);
  const photo = question?.observation.photos[0];
  const source = photo && picture?.(photo, 'large');
  const ground = useGround(photo, source, question?.species);
  const over = question === null && !waiting;
  const { store, online } = useApp();
  const hidden = useLive(whoIsHidden) ?? [];
  useEffect(() => { if (!feed) void store.saveSetting('welcomed', '1').catch(() => {}); }, [feed, store]);
  const scroll = useRef<ScrollViewInstance>(null);
  const shown = question?.observation.uuid;
  useEffect(() => scroll.current?.scrollTo({ y: 0, animated: false }), [shown, answer]);

  if (question === undefined || !picture) return null;
  if (!feed && question === null && asked.length === 0) return <Redirect href="/" />;

  const home = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const words = question ? (
    answer ? (
      <>
        <Reveal asked={answer} picture={picture} />
        {feed ? <View style={styles.words}><ToReport uuid={question.observation.uuid} /></View> : null}
      </>
    ) : (
      <View style={styles.ask}>
        <View style={styles.words}>
          <T as="title">{askFor(question)}</T>
          {feed || asked.length > 0 ? null : <T>{text.round.intro}</T>}
        </View>
        <Choices choices={question.choices} picture={picture} onPick={pick} />
      </View>
    )
  ) : null;

  return (
    <Stand colour={over ? BRAND : ground} screen style={[styles.fill, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <Bands asked={asked.map((a) => a.matched)} />
      <View style={styles.top}>
        <IconButton icon={X} label={text.close} onPress={home} testID="close-round" />
        <T as="strong" accessibilityRole="text">{question ? text.of(asked.length + (answer ? 0 : 1), ROUND) : ''}</T>
        <Button label={text.home.iKnowAGroup} icon={Search} kind="plain" onPress={() => router.push('/new')} testID="know-a-group" />
      </View>
      {question && photo && source ? (
        <View style={[styles.fill, beside && styles.beside]}>
          {beside ? (
            <ScrollView key={question.observation.uuid} style={[styles.record, answer && styles.smaller]} tabIndex={Platform.OS === 'web' ? 0 : undefined}>
              <Record observation={question.observation} source={source} share={short ? 0.66 : 0.8} />
            </ScrollView>
          ) : null}
          <View style={styles.fill}>
            <ScrollView ref={scroll} style={styles.fill} contentContainerStyle={styles.body} tabIndex={Platform.OS === 'web' ? 0 : undefined}>
              {beside ? null : <Record observation={question.observation} source={source} share={answer ? 0.25 : short ? 0.32 : 0.4} />}
              {words}
            </ScrollView>
            <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, space.m) }]}>
              {unsaved ? <T as="small" tone="warn" accessibilityLiveRegion="polite" testID="unsaved">{text.refused.unsaved}</T> : null}
              {answer
                ? <Button label={asked.length === ROUND ? text.round.howItWent : text.nextPhoto} onPress={next} testID="next" />
                : <Button label={text.round.notSure} kind="tonal" onPress={() => pick(null)} testID="show-me" />}
            </View>
          </View>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + space.l }}>
          <View style={styles.column}>
            {waiting ? (
              <View style={styles.wait} accessibilityLiveRegion="polite">
                <T as="title">{text.round.finding}</T>
                <T>{text.round.findingText}</T>
              </View>
            ) : asked.length === 0 ? (
              <Empty
                title={text.round.none}
                action={<Button label={text.round.chooseAnother} onPress={() => router.replace('/new')} />}
              >
                {online ? text.round.tooFew : text.round.offline}
                {hidden.length > 0 ? ` ${text.round.hidden}` : null}
              </Empty>
            ) : <RoundEnd asked={asked} picture={picture} feed={feed} again={again} />}
          </View>
        </ScrollView>
      )}
    </Stand>
  );
}

/** One band for each photo of the round. Filled for a match, half high for a miss. */
function Bands({ asked }: { asked: boolean[] }) {
  const theme = useTheme();
  return (
    <View style={styles.bands} aria-hidden>
      {Array.from({ length: ROUND }, (_, i) => (
        <View
          key={i}
          style={[styles.band, { backgroundColor: asked[i] === undefined ? theme.press : theme.ink, height: asked[i] === false ? 2 : 6 }]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  beside: { flexDirection: 'row', gap: space.l },
  record: { flex: 1.5 },
  smaller: { flex: 1 },
  bands: { flexDirection: 'row', alignItems: 'center', gap: 3, height: 6, marginTop: space.xs, paddingHorizontal: space.l },
  band: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', paddingHorizontal: space.xs },
  body: { flexGrow: 1, gap: space.m },
  ask: { flexGrow: 1, gap: space.m },
  words: { paddingHorizontal: space.l, gap: space.xs },
  wait: { paddingHorizontal: space.l, paddingTop: space.xl, gap: space.s },
  bar: { gap: space.s, paddingHorizontal: space.l, paddingTop: space.s, width: '100%', maxWidth: 640, alignSelf: 'center' },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center' },
});
