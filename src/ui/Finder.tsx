import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ApiError } from '../api/client';
import { untouched } from '../platform/touch';
import { text } from '../text';
import { X } from './icons';
import { Actions, Button, Card, Chip, IconButton, Input, Row, T } from './primitives';
import { space, useLayout } from './theme';

export type Choice = { id: number; label: string };
type Found = Choice & { detail?: string };

export function useFinder(search: (q: string) => Promise<Found[]>) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ query: string; list: Found[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = query.trim();
  return {
    query, setQuery, problem, busy,
    found: found?.query === typed ? found.list : null,
    async run() {
      if (typed.length < 2) return;
      setProblem(null);
      setBusy(true);
      try {
        const list = await search(typed);
        await untouched();
        setFound({ query: typed, list });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        setProblem(text.couldNot[e.kind]);
      } finally {
        setBusy(false);
      }
    },
  };
}

export function Finder({ label, chosen, onChoose, finder: { query, setQuery, found, problem, busy, run } }: {
  label: string; chosen: Choice | null; onChoose: (c: Choice | null) => void;
  finder: ReturnType<typeof useFinder>;
}) {
  const { stack } = useLayout();
  if (chosen)
    return (
      <Card tone="tint">
        <Row>
          <T as="strong" style={styles.fill}>{chosen.label}</T>
          <IconButton icon={X} label={text.begin.remove(chosen.label)} onPress={() => onChoose(null)} />
        </Row>
      </Card>
    );
  return (
    <View style={styles.finder}>
      <T as="small" tone="quiet">{label}</T>
      <Actions>
        <Input
          value={query} onChangeText={setQuery} onSubmitEditing={() => void run()} returnKeyType="search"
          accessibilityLabel={label} autoCorrect={false} style={!stack && styles.fill}
        />
        <Button kind="tonal" label={text.search} busy={busy} onPress={() => void run()} accessibilityLabel={text.begin.searchLabel(label)} />
      </Actions>
      {problem ? <T as="small" tone="warn" accessibilityLiveRegion="polite">{problem}</T> : null}
      {found?.length === 0 ? <T as="small" tone="quiet">{text.begin.nothingFound}</T> : null}
      <View style={styles.wrap}>
        {found?.slice(0, 6).map((c) => (
          <Chip
            key={c.id} role="button" label={c.detail ? `${c.label}, ${c.detail}` : c.label} selected={false}
            onPress={() => { onChoose({ id: c.id, label: c.label }); setQuery(''); }}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  finder: { gap: space.s },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
});
