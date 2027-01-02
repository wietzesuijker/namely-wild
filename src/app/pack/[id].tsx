import * as Haptics from 'expo-haptics';
import { Link, Redirect, Stack, useFocusEffect, useIsFocused, useLocalSearchParams, usePathname, useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, Pressable, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CLIENT_ID } from '../../api/session';
import { credit } from '../../core/photo';
import { masked } from '../../core/hidden';
import { needsDisagreementAnswer } from '../../core/reconcile';
import type { Observation, Taxon } from '../../core/types';
import type { Store } from '../../db/store';
import { text } from '../../text';
import { useApp, useLive, useWaits } from '../../ui/app-state';
import { Choices } from '../../ui/Choices';
import { FeedEnd } from '../../ui/FeedEnd';
import { ChevronLeft, ChevronRight, ExternalLink, Undo2, X } from '../../ui/icons';
import { Given, placeAndDateSentence, ToReport } from '../../ui/ObservationView';
import { Page } from '../../ui/Page';
import { Actions, Button, Empty, IconButton, Row, T } from '../../ui/primitives';
import { type Picture, useGround, usePictures } from '../../ui/questions';
import { SoFarLink } from '../../ui/SoFarLink';
import { Stand } from '../../ui/Stand';
import { ENOUGH, take, useAround } from '../../ui/taken';
import { space, TOUCH, useLayout, useTheme } from '../../ui/theme';
import { WholePhoto } from '../../ui/WholePhoto';
import { day, describe, justSaid, lostAnswer, soFar, waitingFor, whenItGoes, written } from '../../ui/words';

const SHEET = /^\/(photos|name|compare|review|report)\//;

/** A second tap meant for the last record must not decide the next one unseen. */
const SETTLE_MS = 400;
type Tap = { timeStamp: number };

/** Waiting records one at a time. What others called each one stays hidden until the person has answered. */
export default function PackScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const { beside, short, stack } = useLayout();
  const { store, last, refused, sending, filling, fill, online, decide, freshen, naming, undo } = useApp();
  // Undo is only here, so the last answer may go once they leave. A sheet opened from here is not leaving.
  const path = usePathname();
  const [here, setHere] = useState(true);
  const stays = focused || (here && SHEET.test(path));
  if (here !== stays) setHere(stays);
  useEffect(() => (stays ? naming(id) : undefined), [id, stays, naming]);
  const picture = usePictures();
  const load = useCallback(async (s: Store) => {
    const [[pack], observations, decisions, stored, picked, so, hidden] = await Promise.all([
      s.packs(id), s.observations(id), s.packDecisions(id), s.photoUris(), s.blindPicked(), s.soFar(id), s.hidden(),
    ]);
    return { pack, observations, stored, picked, so, hidden, decided: new Map(decisions.map((d) => [d.observation.uuid, d])) };
  }, [id]);
  const data = useLive(load);
  const waits = useWaits();
  /** The record on the screen, or 'done' for the ending. Records that come later do not pull anyone out of that. */
  const [at, setAt] = useState<string | null>(null);
  const [handled, setHandled] = useState(last);
  const [turned, setTurned] = useState({ uuid: '', to: 0 });
  const [unsaved, setUnsaved] = useState<string | null>(null);

  const observations = data?.observations ?? [];
  const open = (o: Observation) => !data?.decided.has(o.uuid) && o.uuid !== last?.uuid;
  const firstOpen = (from: number) => [...observations.slice(from), ...observations.slice(0, from)].find(open) ?? null;

  // A new decision moves on to the next undecided record. Undo comes back to the one undone.
  if (data && last !== handled) {
    setHandled(last);
    if (last?.feed === id) setAt(firstOpen(observations.findIndex((o) => o.uuid === last.uuid) + 1)?.uuid ?? 'done');
    else if (!last && handled?.feed === id) setAt(handled.uuid);
  }
  const shown = at === 'done' ? null : (observations.find((o) => o.uuid === at) ?? firstOpen(0));
  if (!shown && at !== 'done' && observations.length > 0) setAt('done');

  const index = shown ? observations.indexOf(shown) : -1;
  const uuid = shown?.uuid ?? '';
  const turn = turned.uuid === uuid ? turned.to : 0;
  const stage = shown ?? observations.find((o) => o.uuid === last?.uuid) ?? observations.at(-1);
  const photo = stage?.photos[turn];
  const source = photo && picture?.(photo, 'large');
  const ground = useGround(photo, source, stage?.taxon);
  // A photo that is neither in the app nor on the phone comes over the network.
  const visible = photo && (online || data?.stored.has(photo.id) || typeof source === 'number') ? source : undefined;

  const { near, lastPick } = useAround(uuid, last?.uuid ?? '');
  const species = (near?.species ?? []).filter((e) => e.photo).slice(0, 6);

  const mine = data?.decided.get(uuid);
  // The record moved against this one, and only the review screen shows how.
  const held = mine?.reason ?? null;
  const answered = mine !== undefined || data?.picked.has(uuid) === true;
  // Without a photo to look at, a list of names only invites a guess.
  const choices = mine || !visible || species.length < ENOUGH ? [] : species;
  const few = !mine && near !== undefined && choices.length === 0;
  const told = data ? soFar(data.so) : null;

  /** All that is there to tap: a download can replace a photo, bring the choices or move them down while someone looks. */
  const sight = [uuid, told !== null, ...(shown?.photos ?? []).map((p) => p.id), ...choices.map((c) => c.taxon.id)].join();
  /** The time of the tap itself counts. A busy phone runs timers late, and hears of a tap late too. */
  const tapsFrom = useRef(Infinity);
  useLayoutEffect(() => { tapsFrom.current = performance.now() + SETTLE_MS; }, [sight, focused]);
  const onScreen = useRef('');
  useLayoutEffect(() => { onScreen.current = uuid; }, [uuid]);
  useFocusEffect(useCallback(() => {
    const look = () => void freshen(id, () => onScreen.current);
    look();
    const front = AppState.addEventListener('change', (state) => { if (state === 'active') look(); });
    return () => front.remove();
  }, [freshen, id]));
  const scroll = useRef<ScrollViewInstance>(null);
  useEffect(() => scroll.current?.scrollTo({ y: 0, animated: false }), [uuid]);

  const act = async (tap: Tap, run: (o: Observation) => Promise<boolean>) => {
    if (!shown || tap.timeStamp < tapsFrom.current) return;
    tapsFrom.current = Infinity;
    setUnsaved(null);
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    if (!(await run(shown).catch(() => setUnsaved(shown.uuid)))) tapsFrom.current = 0;
  };
  // iNaturalist keeps a name that was sent, so after that only another name can change it.
  const passable = mine?.decision.kind !== 'pass' && mine?.state !== 'sent';
  const pass = (tap: Tap) => void (passable && act(tap, (o) => decide(o, { kind: 'pass' })));
  const choose = (taxon: Taxon, tap: Tap) => void act(tap, async (o) => {
    await store.saveTaxa([taxon]);
    const differs = !answered && (await store.pickBlind(o, taxon)).agreement === 'different';
    if (!differs && !needsDisagreementAnswer(taxon, o.taxon))
      return decide(o, { kind: 'identify', taxon, disagreement: null, body: null });
    take(o.uuid, taxon);
    router.push({ pathname: '/name/[uuid]', params: { uuid: o.uuid, pack: id, pick: 'feed' } });
    return true;
  });
  const name = () => router.push({ pathname: '/name/[uuid]', params: { uuid, pack: id } });
  const go = (by: number) => setAt(observations[index + by]?.uuid ?? at);

  useEffect(() => {
    if (Platform.OS !== 'web' || !focused || !uuid) return;
    const keys: Record<string, (e: KeyboardEvent) => unknown> = {
      i: () => !held && name(), r: (e) => !held && pass(e), ArrowLeft: () => go(-1), ArrowRight: () => go(1),
      ...Object.fromEntries(choices.map((c, i) => [i + 1, (e: KeyboardEvent) => choose(c.taxon, e)])),
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return;
      const run = keys[e.key];
      if (run) { e.preventDefault(); run(e); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!data || !picture) return null;
  const { pack } = data;
  const half = stack ? undefined : styles.half;
  if (pack?.kind === 'practice') return <Redirect href={{ pathname: '/round', params: { feed: id } }} />;
  if (!pack || pack.total === 0)
    return (
      <Page>
        <Stack.Screen options={{ title: pack?.label ?? '', headerShown: true }} />
        {!pack ? <Empty title={text.pack.gone}>{text.pack.goneText}</Empty>
          : filling.has(id) ? <Empty title={text.pack.getting}>{text.pack.gettingText}</Empty>
            : (
              <Empty
                title={text.pack.nothingLeft}
                action={!pack.exhausted && online ? <Button label={text.moreLikeThese} onPress={() => void fill(id)} testID="more" /> : undefined}
              >
                {data.hidden.length > 0 ? text.pack.noLongerOrHidden : text.pack.noLonger}
                {pack.exhausted || online ? null : ` ${text.pack.connect}`}
              </Empty>
            )}
      </Page>
    );

  // An answer given in another feed does not wait for an Undo here.
  const undoable = last?.feed === id ? last : null;
  const lastOne = undoable && data.decided.get(undoable.uuid);
  const why = unsaved === uuid && shown ? 'unsaved' : refused && [uuid, undoable?.uuid].includes(refused.uuid) ? refused.why : null;
  const said = undoable && lastPick !== undefined ? justSaid(undoable.decision, lastPick) : '';
  const undoRow = why ? (
    <T as="small" tone="warn" accessibilityLiveRegion="polite" testID="refused">{text.refused[why]}</T>
  ) : undoable && lastPick !== undefined && lastOne?.state === 'pending' && lastOne.cutOff === null && (!mine || mine === lastOne) ? (
    <Actions key={undoable.uuid} accessibilityLiveRegion="polite">
      <T as="small" style={!stack && styles.fill}>{shown && shown.uuid !== undoable.uuid ? text.pack.lastPhoto(said) : said}</T>
      <Button kind="plain" label={text.undo} icon={Undo2} testID="undo" onPress={() => void undo()} />
    </Actions>
  ) : null;

  const look = shown && (
    <Look placed={!!(pack.filter.near || pack.filter.place)} observation={shown} at={turn} picture={visible} onTurn={(to) => setTurned({ uuid, to })} share={beside ? 0.8 : short || stack ? 0.32 : 0.4} />
  );

  const bar = (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, space.m) }]}>
      {undoRow}
      {!shown ? null : held ? (
        <Button label={text.pack.checkThis} testID="to-review" onPress={() => router.push({ pathname: '/review/[uuid]', params: { uuid } })} />
      ) : (
        <Actions>
          <View style={half}>
            <Button kind={few && visible ? 'filled' : 'tonal'} grow label={mine ? text.pack.change : few ? text.pack.searchAny : text.pack.anotherName} testID="name-it" onPress={name} />
          </View>
          {!passable ? null : (
            <View style={half}>
              <Button kind="tonal" grow label={text.pack.cannotTell} testID="pass" onPress={pass} hint={text.pack.cannotTellHint} />
            </View>
          )}
        </Actions>
      )}
    </View>
  );

  return (
    <Stand colour={ground} screen style={[styles.fill, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <Stack.Screen options={{ title: pack.label, headerShown: false }} />
      <View style={styles.top}>
        <View style={styles.side}>
          <IconButton icon={X} label={text.close} onPress={() => router.dismissTo('/')} testID="close-pack" />
        </View>
        {shown ? <T as="strong">{text.of(index + 1, observations.length)}</T> : null}
        <View style={styles.side}>
          {shown ? <IconButton icon={ChevronLeft} label={text.pack.previous} disabled={index === 0} onPress={() => go(-1)} testID="previous" /> : null}
          {shown ? <IconButton icon={ChevronRight} label={text.pack.next} disabled={index === observations.length - 1} onPress={() => go(1)} testID="next" /> : null}
        </View>
      </View>
      {shown ? <SoFarLink so={data.so} under /> : null}
      {shown ? (
        <View style={[styles.fill, beside && styles.beside]}>
          {beside ? <ScrollView style={styles.fill}>{look}</ScrollView> : null}
          <View style={styles.fill}>
            <ScrollView ref={scroll} style={styles.fill} contentContainerStyle={styles.body} tabIndex={Platform.OS === 'web' ? 0 : undefined}>
              {beside ? null : look}
              <View style={styles.words}>
                <T as="title">
                  {!mine ? waitingFor(shown) : mine.decision.kind === 'pass' ? text.pack.gaveNoName : text.names.youSaid(describe(mine.decision))}
                </T>
                {mine ? (
                  <T>
                    {held ? text.held[held].title : mine.state === 'sent' ? text.sentToINaturalist
                      : lostAnswer(mine, sending)?.title ?? (mine.state === 'sending' ? text.onItsWay
                        : waits && (CLIENT_ID ? whenItGoes({ waits: waits(mine), online, undoable: mine === lastOne }) : text.pack.staysHere))}
                  </T>
                ) : choices.length > 0 ? <T as="small" tone="quiet">{text.pack.within(near!.radiusKm)}</T> : null}
              </View>
              {choices.length > 0 ? (
                <View style={styles.near}><Choices choices={choices} picture={picture} onPick={choose} /></View>
              ) : null}
              {answered ? <Said observation={masked(shown, data.hidden, text.record.someoneHidden)} online={online} /> : (
                <T as="small" tone="quiet" testID="names-hidden" style={styles.words}>{text.pack.notesHidden}</T>
              )}
            </ScrollView>
            {bar}
          </View>
        </View>
      ) : (
        <ScrollView style={styles.fill} contentContainerStyle={styles.column} tabIndex={Platform.OS === 'web' ? 0 : undefined}>
          <FeedEnd
            pack={pack} waiting={observations.filter(open).length} so={data.so}
            onContinue={() => setAt(firstOpen(0)?.uuid ?? 'done')} onAgain={() => setAt(observations[0]!.uuid)}
          />
        </ScrollView>
      )}
      {shown ? null : bar}
    </Stand>
  );
}

/** One photo of the record in full, and where, when and by whom under it. No `picture` when this phone cannot show it now. */
function Look({ observation: o, at, onTurn, picture, share, placed }: {
  observation: Observation; at: number; onTurn: (to: number) => void; picture: Picture | undefined; share: number; placed: boolean;
}) {
  const router = useRouter();
  const photo = o.photos[at];
  const count = o.photos.length;
  return (
    <View>
      {photo && picture ? (
        <WholePhoto
          key={photo.id} picture={picture} share={share}
          label={count > 1 ? text.record.openPhotoOf(at + 1, count) : text.record.openPhoto}
          onPress={() => router.push({ pathname: '/photos/[uuid]', params: { uuid: o.uuid, at: photo.id } })}
        />
      ) : (
        <T style={styles.missing}>
          {photo ? text.record.photoNotHere : text.record.photosGone}
        </T>
      )}
      <View style={styles.under}>
        <T as="small" tone="quiet" style={styles.credit}>
          {placeAndDateSentence(o)} {o.obscured ? `${placed ? text.record.placeHiddenMayBeOutside : text.record.placeHidden} ` : ''}{photo ? credit(photo) : ''}
        </T>
        {count > 1 ? (
          <Row>
            <T as="small">{text.record.photoOf(at + 1, count)}</T>
            <IconButton icon={ChevronRight} label={text.nextPhoto} onPress={() => onTurn((at + 1) % count)} testID="next-photo" />
          </Row>
        ) : null}
      </View>
    </View>
  );
}

/** What others said about the record. Only for someone who has answered. */
function Said({ observation: o, online }: { observation: Observation; online: boolean }) {
  const theme = useTheme();
  return (
    <View style={styles.said}>
      {o.identifications.filter((i) => i.current).reverse().map((i) => <Given key={i.uuid} identification={i} />)}
      {o.notes ? <T dir="auto">{written(o.notes)}</T> : null}
      {o.comments?.map((c) => (
        <View key={c.uuid}><T as="small" tone="quiet">{c.login}, {day(c.createdAt)}</T><T dir="auto">{written(c.body)}</T></View>
      ))}
      {online ? (
        <Link href={`https://www.inaturalist.org/observations/${o.id}`} asChild>
          {/* Link hands on neither its own target nor a style that is a function or a list. */}
          <Pressable style={styles.link} {...{ hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } }}>
            <T as="strong">{text.openOnINaturalist}</T><ExternalLink size={20} color={theme.ink} />
          </Pressable>
        </Link>
      ) : null}
      <ToReport uuid={o.uuid} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  half: { flex: 1, alignSelf: 'stretch' },
  near: { flexGrow: 1 },
  beside: { flexDirection: 'row', gap: space.l },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.xs },
  side: { flexDirection: 'row', width: 2 * TOUCH },
  body: { flexGrow: 1, gap: space.m, paddingBottom: space.s },
  words: { paddingHorizontal: space.l, gap: space.xs },
  missing: { paddingHorizontal: space.l, paddingVertical: space.xxl },
  under: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.s, paddingHorizontal: space.l },
  credit: { flexGrow: 1, flexShrink: 1, flexBasis: 160, paddingVertical: space.s },
  said: { gap: space.m, paddingHorizontal: space.l },
  link: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: space.s, minHeight: TOUCH },
  bar: { paddingHorizontal: space.l, paddingTop: space.s, gap: space.xs, width: '100%', maxWidth: 720, alignSelf: 'center' },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center' },
});
