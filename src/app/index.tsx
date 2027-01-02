import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CLIENT_ID } from '../api/session';
import { text } from '../text';
import { useApp, useLive, useSentNames, useWaits } from '../ui/app-state';
import { Feed } from '../ui/Feed';
import { GROUP_KEYS, GroupTile } from '../ui/Groups';
import { Hero } from '../ui/Hero';
import { loadHome } from '../ui/home';
import { ArrowRight, Search, Settings } from '../ui/icons';
import { Button, IconButton, T } from '../ui/primitives';
import { useGround, usePictures } from '../ui/questions';
import { Stand } from '../ui/Stand';
import { space, useLayout } from '../ui/theme';
import { Wall } from '../ui/Wall';
import { goesAlone } from '../ui/words';

/** Opens on the next photo that waits, with what happened to earlier names above it. */
export default function Home() {
  const { stack } = useLayout();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const home = useLive(loadHome);
  // Kept here as well, because a full phone can't save that the first round was seen.
  const [opened, setOpened] = useState(false);
  const names = useSentNames();
  const waits = useWaits();
  const { online, login } = useApp();
  const picture = usePictures();
  const hero = home?.hero;
  const shown = hero && (hero.kind === 'name' ? hero.observation : hero.question.observation);
  const photo = shown?.photos[0];
  const source = photo && picture?.(photo, 'large');
  const ground = useGround(photo, source ?? undefined, shown?.taxon);

  if (!home || !names || !waits || !picture) return null;
  if (home.fresh && !opened) return <FirstRound onOpen={() => setOpened(true)} />;

  const settled = names.filter((n) => n.finished).length;
  const differ = names.filter((n) => n.unseen && n.result?.kind === 'disagreed').length;
  const asking = home.ready.filter(waits).length;
  const going = home.ready.length - asking;
  const news = [
    differ > 0 && text.home.disagree(differ),
    home.held > 0 && text.home.held(home.held),
    asking > 0 && (CLIENT_ID ? text.home.ready : text.home.onThisPhone)(asking),
    // With a connection they are gone in a moment, and a line would take everything under it along. The button says it.
    going > 0 && !online && goesAlone(going, online),
    settled > 0 && text.home.settled(settled),
  ].filter((line) => line !== false);
  const next = home.held > 0 ? text.lookAgain
    : asking > 0 && CLIENT_ID ? text.checkAndSend
      : going + home.sending > 0 && online ? text.home.onTheWay(going + home.sending)
        : home.sent > 0 ? text.home.seeWhatHappened : text.seeYourNames;

  return (
    <Stand colour={ground} screen style={[styles.fill, { paddingTop: insets.top }]}>
      <ScrollView
        contentContainerStyle={[styles.page, {
          paddingBottom: insets.bottom + space.xxl, paddingLeft: insets.left, paddingRight: insets.right,
        }]}
      >
        <View>
          <View style={styles.top}>
            <Button label={text.home.iKnowAGroup} icon={Search} kind="plain" onPress={() => router.push('/new')} testID="new-pack" />
            <View style={styles.account}>
              {login ? <T as="small" numberOfLines={1} style={styles.login}>{login}</T>
                : CLIENT_ID ? <Button label={text.signIn} kind="plain" onPress={() => router.push('/settings')} testID="account" /> : null}
              <IconButton icon={Settings} label={text.settings} onPress={() => router.push('/settings')} />
            </View>
          </View>
          {hero && source ? <Hero hero={hero} source={source} /> : null}
        </View>
        {news.length > 0 || going > 0 || home.sent > 0 ? (
          <View style={styles.section}>
            <T as="heading">{text.yourNames}</T>
            {news.map((line) => <T key={line}>{line}</T>)}
            <Button label={next} icon={ArrowRight} kind="tonal" onPress={() => router.push('/outbox')} testID="outbox" />
          </View>
        ) : null}
        {home.feeds.map((feed) => <Feed key={feed.pack.id} {...feed} />)}
        <View style={styles.groups}>
          <View style={styles.section}>
            <T as="heading">{text.home.wait}</T>
            <T>{text.home.waitText}</T>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
            {GROUP_KEYS.map((g) => <GroupTile key={g} group={g} width={stack ? 180 : 132} onPress={() => router.push({ pathname: '/new', params: { group: g } })} />)}
          </ScrollView>
        </View>
        {home.matched > 0 ? (
          <View style={styles.wall}>
            <View style={styles.section}><T as="heading">{text.home.matched(home.matched)}</T></View>
            <Wall species={home.met} among={[...home.met, ...home.toMeet]} met />
          </View>
        ) : null}
        {home.toMeet.length > 0 ? (
          <View style={styles.wall}>
            <View style={styles.section}>
              <T as="heading">{text.home.speciesToMeet}</T>
              <T>{home.speciesNear ? text.home.speciesNear : text.home.speciesFirst}</T>
            </View>
            <Wall species={home.toMeet} among={[...home.met, ...home.toMeet]} met={false} />
          </View>
        ) : null}
      </ScrollView>
    </Stand>
  );
}

/** Opens on top of Home, so that every way back from the first round ends here and not outside the app. */
function FirstRound({ onOpen }: { onOpen(): void }) {
  const router = useRouter();
  useFocusEffect(useCallback(() => {
    router.push('/round');
    onOpen();
  }, [router, onOpen]));
  return null;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { gap: space.xxl, width: '100%', maxWidth: 1080, alignSelf: 'center' },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', paddingHorizontal: space.xs, minHeight: 56 },
  account: { flexDirection: 'row', alignItems: 'center', marginLeft: 'auto' },
  login: { maxWidth: 120 },
  section: { gap: space.m, paddingHorizontal: space.l, maxWidth: 640 },
  wall: { gap: space.l },
  groups: { gap: space.l },
  strip: { gap: space.s, paddingHorizontal: space.l },
});
