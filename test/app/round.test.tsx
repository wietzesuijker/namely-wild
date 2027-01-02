import { act, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import type { Store } from '../../src/db/store';
import { AppProvider } from '../../src/ui/app-state';
import { firstQuestion, useRound } from '../../src/ui/questions';
import { germanica, observation, vulgaris } from '../core/fixtures';

jest.mock('expo-network', () => ({ NetworkStateType: { CELLULAR: 'CELLULAR' }, useNetworkState: () => ({ isConnected: true, type: 'WIFI' }) }));
jest.mock('../../src/platform/photos', () => ({ photoFiles: {} }));
jest.mock('../../src/api/session', () => ({ signedInAs: async () => null, signOut: async () => {} }));

test('with no space left the first round opens, and says so when an answer could not be saved', async () => {
  const full = jest.fn(async () => { throw new Error('disk full'); });
  const practise = jest.fn<Promise<unknown>, []>(full);
  const store = {
    subscribe: () => () => {}, packs: async () => [], setting: async () => null, hidden: async () => [], practiceAnswer: async () => null, saveTaxa: full, practise,
  } as unknown as Store;
  const wrapper = ({ children }: { children: ReactNode }) => <AppProvider store={store} initialLogin={null}>{children}</AppProvider>;
  const { result } = await renderHook(() => useRound(undefined), { wrapper });
  const { question } = result.current;
  expect(question).toBeTruthy();

  await act(async () => result.current.pick(null));
  expect(result.current).toMatchObject({ question, answer: null, unsaved: true, asked: [] });

  practise.mockResolvedValue({ matched: false, species: question!.species });
  await act(async () => result.current.pick(null));
  expect(result.current).toMatchObject({ unsaved: false, asked: [{ matched: false }] });
});

test('a question is asked only when there is a photo of its answer', async () => {
  const entry = (taxon: typeof germanica, photo: boolean) => ({ taxon, count: 9, photo: photo ? { id: taxon.id, template: 'https://p/{size}.jpg', attribution: '(c) a' } : null });
  const ask = (answerHasPhoto: boolean) => firstQuestion({
    observations: async () => [observation(1, { taxon: germanica })], practiceAnswers: async () => [], practiceAnswer: async () => null,
    nearby: async () => ({ species: [entry(germanica, answerHasPhoto), entry(vulgaris, true)], radiusKm: 50 }),
  } as unknown as Store, 'feed');
  expect((await ask(true))?.species).toEqual(germanica);
  expect(await ask(false)).toBeNull();
});
