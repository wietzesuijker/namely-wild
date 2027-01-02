import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { ApiError } from '../api/client';
import { rich } from '../core/colour';
import type { Focus, PackFilter, PackKind } from '../core/filter';
import type { Position } from '../core/types';
import { here } from '../platform/here';
import { text } from '../text';
import { useApp } from '../ui/app-state';
import { useBegin } from '../ui/begin';
import { type Choice, Finder, useFinder } from '../ui/Finder';
import { GROUP, GROUP_KEYS, type GroupKey, GroupTile } from '../ui/Groups';
import { ArrowRight } from '../ui/icons';
import { Page } from '../ui/Page';
import { Actions, Button, Chip, T } from '../ui/primitives';
import { Stand } from '../ui/Stand';
import { plainName } from '../ui/TaxonName';
import { BRAND, radius, space, useLayout, useTheme } from '../ui/theme';

const TRIPS = [null, 50, 100, 200];
/** Twenty insect records took 10 MB with the photos of the species to compare. */
const MB_EACH = 0.5;
const { orders: ORDERS, records: RECORDS } = text.begin;

type What = { group: GroupKey } | { taxon: Choice } | null;
type Where = { kind: 'near' } | { kind: 'place'; place: Choice | null } | { kind: 'anywhere' };
type Setup = { what: What; where: Where; records: Focus | 'all'; order: PackFilter['order']; trip?: number | null };

const START: Setup = { what: null, where: { kind: 'anywhere' }, records: 'finish', order: 'random' };
const SETTING = 'last-group';

const isGroup = (key: string | undefined): key is GroupKey => key !== undefined && Object.hasOwn(GROUP, key);

/** Nothing that waits without any name can stop at a species, be threatened, be introduced or be out of place. */
const unnamed = (what: What) => what !== null && 'group' in what && what.group === 'unnamed';

function filterOf({ what, where, records, order, trip }: Setup, near: Position | null, kind: PackKind): PackFilter {
  const group = what && 'group' in what && what.group !== 'any' ? what.group : null;
  return {
    group, taxon: what && 'taxon' in what ? what.taxon : null,
    place: where.kind === 'place' ? where.place : null, near,
    order, focus: records === 'all' || unnamed(what) ? null : records, trip: kind === 'practice' ? null : trip,
  };
}

const nameOf = (what: NonNullable<What>) => ('taxon' in what ? what.taxon.label : text.groups[what.group]);

/** Someone says what they know, and gets photos of exactly that to put a name to. */
export default function KnowAGroup() {
  const { group, learn } = useLocalSearchParams<{ group?: string; learn?: string }>();
  const { store } = useApp();
  const [setup, setSetup] = useState<Setup | null>(null);

  useEffect(() => {
    void store.setting(SETTING).then((saved) => {
      const last = saved ? JSON.parse(saved) as Setup : START;
      // Another version of the app may have saved a choice that this one does not have.
      if (!(last.records in RECORDS)) last.records = START.records;
      setSetup({ ...last, what: isGroup(group) ? { group } : learn === '1' ? null : last.what });
    });
  }, [store, group, learn]);

  if (!setup) return null;
  const { what } = setup;
  return (
    <Stand colour={what && 'group' in what ? rich(GROUP[what.group].mean) : BRAND} screen style={styles.fill}>
      <Form setup={setup} change={(part) => setSetup({ ...setup, ...part })} learn={learn === '1'} />
    </Stand>
  );
}

function Form({ setup, change, learn }: {
  setup: Setup; change: (part: Partial<Setup>) => void;
  /** Someone comes from the first round, so learning is the next step for them. */
  learn: boolean;
}) {
  const theme = useTheme();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { stack } = useLayout();
  const { store, api, online } = useApp();
  const beginFeed = useBegin();
  const [busy, setBusy] = useState<PackKind | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const taxa = useFinder(async (q) =>
    (await api.searchTaxa(q)).map((t) => ({ id: t.id, label: plainName(t), detail: text.ranked(t.rank).join(t.name) })));
  const places = useFinder((q) => api.searchPlaces(q));
  // Only the group and the place are asked of a learner, so nothing else chosen earlier may count unseen.
  const asked = learn ? { ...START, what: setup.what, where: setup.where } : setup;
  const { what, where, records, order, trip = null } = asked;
  const set = (part: Partial<Setup>) => { change(part); setProblem(null); };

  const column = Math.min(width, 640) - 2 * space.l;
  const across = column >= 500 ? 4 : column >= 320 && !stack ? 3 : 2;
  const tile = Math.floor((column - (across - 1) * space.m) / across);

  const begin = async (kind: PackKind) => {
    if (!what) return;
    if (where.kind === 'place' && !where.place) {
      await places.run();
      setProblem(places.query.trim() ? text.begin.chooseMeant(places.query.trim()) : text.begin.choosePlace);
      return;
    }
    setBusy(kind);
    setProblem(null);
    try {
      const near = where.kind === 'near' ? await here() : null;
      if (where.kind === 'near' && !near) {
        setProblem(text.begin.noPosition);
        return;
      }
      const id = await beginFeed(nameOf(what), filterOf(asked, near, kind), kind);
      if (!id) {
        setProblem(kind === 'practice' ? text.begin.noneToLearn
          : order === 'waited' ? text.begin.noneWaited
            : text.begin.noneWait);
        return;
      }
      // Losing what this screen remembers is no reason to call it a failure.
      await store.saveSetting(SETTING, JSON.stringify(setup)).catch(() => {});
      router.replace(kind === 'practice' ? { pathname: '/round', params: { feed: id } } : { pathname: '/pack/[id]', params: { id } });
    } catch (e) {
      setProblem(text.couldNot[e instanceof ApiError ? e.kind : 'unsaved']);
    } finally {
      setBusy(null);
    }
  };

  const header = (
    <Stack.Screen
      options={{ title: '', headerStyle: { backgroundColor: theme.page }, headerTintColor: theme.ink, contentStyle: { backgroundColor: theme.page } }}
    />
  );

  if (!what)
    return (
      <>
        {header}
        <Page>
          <T as="title">{learn ? text.begin.learnTitle : text.begin.title}</T>
          <Finder label={text.begin.searchGroup} chosen={null} finder={taxa} onChoose={(taxon) => { if (taxon) set({ what: { taxon } }); }} />
          {learn ? null : (
            <Finder label={text.begin.searchPlace} chosen={null} finder={places} onChoose={(place) => { if (place) set({ what: { group: 'any' }, where: { kind: 'place', place } }); }} />
          )}
          <View style={[styles.wrap, { gap: space.m }]}>
            {GROUP_KEYS.filter((g) => !learn || g !== 'unnamed').map((g) => <GroupTile key={g} group={g} width={tile} onPress={() => set({ what: { group: g } })} />)}
          </View>
        </Page>
      </>
    );

  return (
    <>
      {header}
      <Page
        bar={
          <>
            {problem ? <T tone="warn" accessibilityLiveRegion="polite">{problem}</T> : null}
            {online ? null : <T as="small">{text.begin.connect}</T>}
            <Actions>
              {unnamed(what) ? null : (
                <Button label={text.begin.learnFirst} kind={learn ? 'filled' : 'tonal'} grow busy={busy === 'practice'} disabled={busy !== null} onPress={() => void begin('practice')} testID="learn" />
              )}
              <Button label={text.begin.namePhotos} icon={ArrowRight} kind={learn && !unnamed(what) ? 'tonal' : 'filled'} grow busy={busy === 'identify'} disabled={busy !== null} onPress={() => void begin('identify')} testID="download" />
            </Actions>
          </>
        }
      >
        <View style={styles.what}>
          {'group' in what ? <Image source={GROUP[what.group].photo} contentFit="cover" accessibilityLabel="" style={[styles.photo, { backgroundColor: theme.card }]} /> : null}
          <View style={styles.names}>
            <T as="title">{nameOf(what)}</T>
            <View style={styles.wrap}><Button label={text.begin.chooseAnother} kind="tonal" onPress={() => set({ what: null })} /></View>
          </View>
        </View>
        <Part title={text.begin.where}>
          <View style={styles.wrap} accessibilityRole="radiogroup">
            <Chip label={text.begin.near} selected={where.kind === 'near'} onPress={() => set({ where: { kind: 'near' } })} />
            <Chip label={text.begin.anywhere} selected={where.kind === 'anywhere'} onPress={() => set({ where: { kind: 'anywhere' } })} />
            <Chip label={text.begin.aPlace} selected={where.kind === 'place'} onPress={() => set({ where: { kind: 'place', place: null } })} />
          </View>
          {where.kind === 'place' ? (
            <Finder label={text.begin.searchPlace} chosen={where.place} finder={places} onChoose={(place) => set({ where: { kind: 'place', place } })} />
          ) : null}
        </Part>
        {learn || unnamed(what) ? null : (
          <Part title={text.begin.which}>
            <View style={styles.wrap} accessibilityRole="radiogroup">
              {(Object.keys(RECORDS) as (keyof typeof RECORDS)[]).map((r) => (
                <Chip key={r} label={RECORDS[r].label} selected={records === r} onPress={() => set({ records: r })} />
              ))}
            </View>
            <T>{RECORDS[records].says}</T>
          </Part>
        )}
        {learn ? null : (
          <>
            <Part title={text.begin.first}>
              <View style={styles.wrap} accessibilityRole="radiogroup">
                {(Object.keys(ORDERS) as (keyof typeof ORDERS)[]).map((o) => (
                  <Chip key={o} label={ORDERS[o]} selected={order === o} onPress={() => set({ order: o })} />
                ))}
              </View>
              {order === 'newest' ? (
                <T as="small" tone="quiet">{text.begin.newestNote}</T>
              ) : null}
            </Part>
            <Part title={text.begin.howMany}>
              <View style={styles.wrap} accessibilityRole="radiogroup">
                {TRIPS.map((t) => (
                  <Chip key={t} label={t ? text.begin.forATrip(t) : text.begin.aFew} selected={trip === t} onPress={() => set({ trip: t })} />
                ))}
              </View>
              <T>
                {trip ? text.begin.tripText(trip * MB_EACH) : text.begin.aFewText}
              </T>
            </Part>
          </>
        )}
      </Page>
    </>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.part}>
      <T as="heading">{title}</T>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  what: { flexDirection: 'row', gap: space.l, alignItems: 'center' },
  photo: { width: 132, height: 132, borderRadius: radius },
  names: { flex: 1, gap: space.m },
  part: { gap: space.m, paddingTop: space.s },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
});
