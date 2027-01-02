import type { Taxon } from '../../src/core/types';
import { text } from '../../src/text';
import { verdict } from '../../src/ui/Reveal';
import { askFor } from '../../src/ui/words';
import { germanica, observation, vulgaris } from '../core/fixtures';

jest.mock('react-native-reanimated', () => ({ cubicBezier: jest.fn() }));

const wasp = { ...germanica, common: 'Avispa' };
const other = { ...vulgaris, common: 'Avispa' };
const question = (...taxa: Taxon[]) =>
  ({ observation: observation(1, { taxon: wasp }), species: wasp, choices: taxa.map((taxon) => ({ taxon, count: 1, photo: null })) });

test('two species that share a common name are told apart by their scientific names', () => {
  expect(askFor(question(wasp, other))).toBe(text.round.aOrB('Vespula germanica', 'Vespula vulgaris'));
  expect(askFor(question(wasp, vulgaris))).toBe(text.round.aOrB('Avispa', 'Common Yellowjacket'));
  expect(verdict({ question: question(wasp, other), pick: other, matched: false })).toBe(text.round.thisIs('Vespula germanica'));
  expect(verdict({ question: question(wasp, other), pick: wasp, matched: true })).toBe(text.round.yes('Avispa'));
});
