import { compare } from '../core/compare';
import type { Moved } from '../core/moved';
import { plain } from '../core/plain';
import type { Question } from '../core/question';
import type { Since } from '../core/since';
import type { Decision, Identification, Observation, Taxon } from '../core/types';
import type { BlindPick, DecisionRecord, SoFar } from '../db/store';
import { dateLanguage, text } from '../text';
import { nameBeside, plainName } from './TaxonName';

/** What someone wrote on iNaturalist, without its markup. */
export const written = (raw: string) => plain(raw, text.record.picture);
export const describe = (d: Decision) => (d.kind === 'pass' ? text.names.passed : plainName(d.taxon));

export const askFor = ({ choices: [a, b, ...more] }: Question) =>
  (a && b && more.length === 0 ? text.round.aOrB(nameBeside(a.taxon, b.taxon), nameBeside(b.taxon, a.taxon)) : text.round.which);

/** What to ask about a record that waits, without giving away what others called it. */
export const waitingFor = ({ taxon }: Observation) =>
  (taxon ? text.record.someoneNamed : text.record.nobodyNamed);

/** What an answer just did for its record. `pick` is missing when the earlier name was already in sight. */
export const justSaid = (d: Decision, pick: BlindPick | null) => {
  if (d.kind === 'pass' || !pick) return text.sentence(describe(d));
  const name = plainName(d.taxon);
  const agreement = pick.existing && compare(d.taxon, pick.existing);
  return !agreement ? text.pack.firstName(name)
    : agreement === 'same' ? text.pack.sameName(name)
      : agreement === 'finer' ? text.pack.tookItTo(name, d.taxon.rank) : text.sentence(name);
};

/** What a feed moved on, one line for each thing that happened. */
export const movedLines = (m: Moved) => [
  m.same > 0 && text.feedEnd.same(m.same),
  m.finer > 0 && text.feedEnd.finer(m.finer),
  m.coarser > 0 && text.feedEnd.coarser(m.coarser),
  m.different > 0 && (m.same > 0 ? text.feedEnd.differentFromIt : text.feedEnd.different)(m.different),
  m.unnamed > 0 && text.feedEnd.unnamed(m.unnamed),
  m.passed > 0 && text.feedEnd.passed(m.passed),
].filter((line) => line !== false);

/** Where the first name came from, when iNaturalist's image model offered it. */
export const suggestedTo = ({ observer, identifications }: Observation, name: Taxon) => {
  const first = identifications.find((i) => i.current && i.taxon.id === name.id);
  return !first?.suggested ? null : first.login === observer ? text.record.photographerChose : text.record.someoneChose;
};

/** What someone else did with a name after it was sent. */
export const heard = (mine: Taxon, { kind, other }: Extract<Since, { other: Identification }>) => ({
  disagreed: text.names.disagreed(plainName(mine), other.login, plainName(other.taxon)),
  finer: text.names.finer(other.login, plainName(other.taxon)),
  agreed: text.names.agreed(other.login, plainName(other.taxon)),
})[kind];

/** Who named it, and whether they agree. Newest first. */
export const namedBy = (given: Identification[]) => {
  const [latest] = given;
  if (!latest) return text.record.nobody;
  if (given.length === 1) return text.record.namedBy(latest.login, day(latest.createdAt));
  return text.record.people(given.length, new Set(given.map((i) => i.taxon.id)).size);
};

export const day = (iso: string) =>
  new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString(dateLanguage, {
    year: 'numeric', month: 'short', day: 'numeric',
  }).replaceAll(' ', '\u00a0');

export const megabytes = (bytes: number) =>
  bytes < 1_000_000 ? text.setup.under1Mb : `${Math.round(bytes / 1_000_000)} MB`;

/** What happened in a feed so far, or null when nothing did. */
export const soFar = ({ sent, research, held }: SoFar) => [
  sent > 0 ? text.feedEnd.sent(sent) : null,
  research > 0 ? text.feedEnd.research(research) : null,
  held > 0 ? text.feedEnd.held(held) : null,
].filter(Boolean).join(', ') || null;

/** When an answer that is not sent yet goes. `undoable` is whether it is the one that can still be taken back. */
export const whenItGoes = ({ waits, online, undoable }: { waits: boolean; online: boolean; undoable: boolean }) =>
  waits ? text.pack.untilPressed
    : !online ? text.pack.untilOnline
      : undoable ? text.pack.untilNext : text.pack.byItself;

/** What to say of names that need no press. */
export const goesAlone = (n: number, online: boolean) =>
  (online ? text.names.goesAlone : text.names.goesAloneOnline)(n);

/** What to say when the answer from iNaturalist was lost. `sending` is whether a send is running now. */
export const lostAnswer = ({ state, cutOff, decidedAt }: DecisionRecord, sending: boolean) => {
  if (state === 'sending') return sending ? null : text.maybeSent;
  if (state === 'sent' || cutOff === null) return null;
  return cutOff.at < decidedAt ? text.earlierMaybeSent : text.maybeSent;
};
