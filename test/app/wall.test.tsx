import { render, screen } from '@testing-library/react-native';
import { text } from '../../src/text';
import { Wall } from '../../src/ui/Wall';
import { germanica, vulgaris } from '../core/fixtures';

test('a species matched and one still to meet are told apart when they share a common name', async () => {
  const met = { taxon: { ...germanica, common: 'Avispa' }, photo: null, uri: null };
  const toMeet = { taxon: { ...vulgaris, common: 'Avispa' }, photo: null, uri: null };
  await render(<Wall species={[met]} among={[met, toMeet]} met />);
  expect(screen.getByLabelText(text.home.matchedLabel('Vespula germanica'))).toBeTruthy();
});
