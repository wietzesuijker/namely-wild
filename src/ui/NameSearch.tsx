import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { FlatList, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError } from '../api/client';
import type { Observation, Taxon } from '../core/types';
import type { Store } from '../db/store';
import { untouched } from '../platform/touch';
import { text } from '../text';
import { useApp, useLive } from './app-state';
import { Globe, MessageSquare } from './icons';
import { Offer, type Offered } from './Offer';
import { Button, Input, T } from './primitives';
import { RecordStand } from './RecordStand';
import { takenFor } from './taken';
import { space, useLayout } from './theme';
import { wider } from './wider';

/** So many species come before the groups, so that nobody has to scroll past all of them to be less sure. */
const FIRST = 4;

/** Names for a record: with photos of what lives near it before anything is typed, then whatever matches. */
export function NameSearch({ observation, packId, blind, unsaved, body, onBody, onChoose }: {
  observation: Observation; packId: string | null; blind: boolean;
  unsaved: boolean; body: string; onBody: (b: string) => void; onChoose: (t: Taxon) => void;
}) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { api, online } = useApp();
  const { beside, stack } = useLayout();
  const { uuid } = observation;
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [remote, setRemote] = useState<{ query: string; taxa: Taxon[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [commenting, setCommenting] = useState(body !== '');
  const list = useRef<FlatList<Offered>>(null);
  const typed = query.trim();

  useFocusEffect(useCallback(() => {
    const taken = takenFor(uuid);
    if (taken) onChoose(taken);
  }, [uuid, onChoose]));

  const look = useCallback(async (s: Store) => {
    // The species near a record are looked up within the family on record, so they would give it away.
    const near = typed || blind ? null : await s.nearby(uuid);
    const species = typed ? await s.searchTaxa(typed, packId) : (near?.species ?? []).map((e) => e.taxon);
    const ids = new Set(species.map((t) => t.id));
    const surest = typed ? species.slice(0, 1) : species;
    const groups = wider(surest, await s.taxa(surest.flatMap((t) => t.ancestors)));
    const lately = typed ? [] : (await s.recentTaxa()).filter((t) => !ids.has(t.id));
    const references = await s.references([...species, ...lately].map((t) => t.id));
    const photo = (t: Taxon) => references.get(t.id)?.uri ?? [];
    const within = (group?: Taxon) => species.filter((t) => group && t.ancestors.includes(group.id));
    const alone = (taxon: Taxon): Offered => {
      const own = [photo(taxon)].flat();
      return own.length > 0 ? { taxon, own: true, photos: own } : { taxon, photos: within(taxon).flatMap(photo) };
    };
    const unsure = (taxon: Taxon, i: number): Offered => {
      const narrower = within(groups[i - 1]);
      // What the narrower group lacks comes first, or both would show the same photos.
      const members = within(taxon).sort((a, b) => Number(narrower.includes(a)) - Number(narrower.includes(b)));
      return { taxon, only: true, photos: members.flatMap(photo) };
    };
    return {
      typed, radiusKm: species.length > 0 ? near?.radiusKm : undefined,
      offers: [
        ...species.slice(0, FIRST).map(alone),
        ...groups.map(unsure).filter((o) => !ids.has(o.taxon.id)),
        ...species.slice(FIRST).map(alone),
      ],
      lately: lately.map(alone),
    };
  }, [typed, packId, blind, uuid]);
  const found = useLive(look);
  if (!found) return null;

  const { offers, lately } = found;
  const known = new Set(offers.map((o) => o.taxon.id));
  const extra = remote?.query === typed ? remote.taxa.filter((t) => !known.has(t.id)) : null;
  const everywhere = async () => {
    setSearching(true);
    setProblem(null);
    try {
      const taxa = await api.searchTaxa(typed);
      await untouched();
      setRemote({ query: typed, taxa });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setProblem(e.kind === 'offline' ? text.name.unanswered : text.couldNot[e.kind]);
    } finally {
      setSearching(false);
    }
  };
  const cells = found.radiusKm !== undefined && !stack ? offers : [];
  const lines = [...(cells.length > 0 ? [] : offers), ...lately, ...(extra ?? []).map((taxon): Offered => ({ taxon, photos: [] }))];
  const show = (offer: Offered, index: number, cell = false) => (
    <Offer
      key={offer.taxon.id} offer={{ ...offer, photos: offer.photos.slice(0, cell ? 3 : 1) }} index={index} cell={cell}
      onChoose={() => onChoose(offer.taxon)}
      onCompare={() => router.push({
        pathname: '/compare/[uuid]', params: { uuid, taxon: offer.taxon.id, ...(packId && { pack: packId }) },
      })}
    />
  );
  const comment = commenting ? null : (
    <Button kind="plain" icon={MessageSquare} label={text.name.addComment} testID="add-comment" onPress={() => setCommenting(true)} />
  );
  return (
    <RecordStand observation={observation} title={text.titles.name} right={stack ? undefined : comment} small={focused || typed !== ''}>
      <View style={styles.field}>
        <T as="small">{text.name.field}</T>
        <Input
          main testID="name-search" value={query} onChangeText={(q) => {
            setQuery(q);
            setProblem(null);
            list.current?.scrollToOffset({ offset: 0, animated: false });
          }}
          // A keyboard would lie over the photos on offer.
          autoFocus={offers.length === 0 || (Platform.OS === 'web' && beside)}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          autoCorrect={false} autoCapitalize="none" accessibilityLabel={text.name.field}
        />
      </View>
      {unsaved ? <T tone="warn" accessibilityLiveRegion="polite" testID="unsaved" style={styles.note}>{text.refused.unsaved}</T> : null}
      <FlatList
        ref={list}
        keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled"
        data={lines} keyExtractor={(o) => String(o.taxon.id)}
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, space.l) }}
        ListHeaderComponent={
          <>
            {commenting ? (
              <View style={styles.field}>
                <T as="small">{text.name.comment}</T>
                <Input
                  value={body} onChangeText={onBody} multiline accessibilityLabel={text.name.comment} testID="comment"
                  // iNaturalist refuses a longer one, and only once it is sent.
                  maxLength={5000}
                  autoFocus={body === ''} style={styles.comment}
                />
              </View>
            ) : stack ? comment : null}
            {found.radiusKm !== undefined ? (
              <T as="small" tone="quiet" style={styles.note}>
                {text.name.within(found.radiusKm)}
              </T>
            ) : null}
            <View style={styles.grid}>{cells.map((o, i) => show(o, i, true))}</View>
          </>
        }
        renderItem={({ item, index }) => (
          <>
            {item === lately[0] ? <T as="small" tone="quiet" style={styles.note}>{text.name.lately}</T> : null}
            {show(item, cells.length + index)}
          </>
        )}
        ListFooterComponent={typed ? (
          <View style={styles.footer}>
            {offers.length === 0 && !extra ? <T>{text.name.noneHere}</T> : null}
            {extra?.length === 0 && offers.length === 0 ? <T>{text.name.noneThere}</T> : null}
            {problem || !online ? <T tone={problem ? 'warn' : 'ink'} accessibilityLiveRegion="polite">{problem ?? text.name.offline}</T> : null}
            {!extra && online ? (
              <Button kind="tonal" icon={Globe} label={text.name.searchAll} busy={searching} testID="search-all" onPress={() => void everywhere()} />
            ) : null}
          </View>
        ) : undefined}
      />
    </RecordStand>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.xs, paddingHorizontal: space.l, paddingBottom: space.s },
  comment: { minHeight: 72, paddingVertical: space.m, textAlignVertical: 'top' },
  note: { paddingHorizontal: space.l, paddingVertical: space.s },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 2 },
  footer: { gap: space.m, padding: space.l },
});
