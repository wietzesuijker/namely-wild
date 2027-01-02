import { z } from 'zod';
import type { Language } from '../core/language';
import type { ChecklistEntry, Comment, Observation, Photo, Position, Taxon } from '../core/types';

const rawTaxon = z.object({
  id: z.number(),
  name: z.string(),
  rank: z.string().nullish(),
  rank_level: z.number().nullish(),
  preferred_common_name: z.string().nullish(),
  ancestor_ids: z.array(z.number()).nullish(),
  /** Set by the client. iNaturalist does not say it. */
  language: z.custom<Language>().optional(),
});

// Search results end `ancestor_ids` with the taxon itself, /taxa/{id} does not.
const toTaxon = (t: z.output<typeof rawTaxon>): Taxon => ({
  id: t.id,
  name: t.name,
  rank: t.rank ?? '',
  rankLevel: t.rank_level ?? 0,
  common: t.preferred_common_name || null,
  language: t.language,
  ancestors: (t.ancestor_ids ?? []).filter((id) => id !== t.id),
});
const taxon = rawTaxon.transform(toTaxon);

const rawPhoto = z.object({ id: z.number(), url: z.string(), attribution: z.string().nullish() });
const toPhoto = (p: z.output<typeof rawPhoto>): Photo => ({
  id: p.id,
  template: p.url.replace(/\/square\.(\w*)/, '/{size}.$1'),
  attribution: p.attribution ?? '',
});
const photo = rawPhoto.transform(toPhoto);

/** A photo without an open licence, or one that cannot be read, counts as no photo. */
const licensedPhoto = rawPhoto.extend({ license_code: z.string() }).transform(toPhoto).nullish().catch(null);

/** What a report names. Without it an item can be read, only not reported. */
const reportable = z.number().optional().catch(undefined);

/** A comment that a moderator hid still arrives with its text. It is dropped, like one that cannot be read. A hidden identification still counts, so only its text goes. */
const comment = z
  .object({
    id: reportable, uuid: z.string(), created_at: z.string(), body: z.string().min(1), user: z.object({ id: reportable, login: z.string() }),
    hidden: z.literal(false).nullish(),
  })
  .transform((c): Comment => ({ id: c.id, userId: c.user.id, uuid: c.uuid, login: c.user.login, createdAt: c.created_at, body: c.body }))
  .nullable().catch(null);

/** iNaturalist writes a position as "lat,lng". */
const position = z.string().nullish().catch(null).transform((s): Position | null => {
  const found = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(s ?? '');
  return found ? { lat: Number(found[1]), lng: Number(found[2]) } : null;
});

const EVIDENCE = 22;
/** Organism, gall and leaf mine. A gall or a mine is how its maker is known, and what the photos of the species show. */
const ITSELF = [24, 29, 32];

export const observation = z
  .object({
    id: z.number(),
    uuid: z.guid(),
    observed_on: z.string().nullish(),
    place_guess: z.string().nullish(),
    obscured: z.boolean().nullish(),
    description: z.string().nullish(),
    license_code: z.string().nullish(),
    quality_grade: z.enum(['casual', 'needs_id', 'research']),
    prefers_community_taxon: z.boolean().nullish(),
    user: z.object({ id: reportable, login: z.string(), prefers_community_taxa: z.boolean().nullish() }),
    taxon: taxon.nullish(),
    community_taxon: taxon.nullish(),
    photos: z.array(photo).nullish(),
    location: position,
    identifications: z
      .array(
        z.object({
          id: reportable,
          uuid: z.string(),
          current: z.boolean(),
          disagreement: z.boolean().nullish(),
          vision: z.boolean().nullish(),
          created_at: z.string(),
          body: z.string().nullish(),
          hidden: z.boolean().nullish(),
          user: z.object({ id: reportable, login: z.string() }),
          taxon: taxon.nullish(),
        }),
      )
      .nullish(),
    comments: z.array(comment).nullish(),
    annotations: z.array(z.object({
      controlled_attribute_id: z.number(), controlled_value_id: z.number(), vote_score: z.number().nullish(),
    })).nullish().catch(null),
  })
  .transform((o): Observation => {
    // Observers can opt out of the community taxon; iNaturalist then compares IDs with the community's.
    const optedOut =
      o.prefers_community_taxon === false ||
      (o.user.prefers_community_taxa === false && o.prefers_community_taxon == null);
    // One record can be marked as both the animal and its track. A mark that was voted down does not count.
    const evidence = (o.annotations ?? []).filter((a) => a.controlled_attribute_id === EVIDENCE && (a.vote_score ?? 0) >= 0);
    return {
      id: o.id,
      uuid: o.uuid,
      observedOn: o.observed_on ?? null,
      place: o.place_guess ?? null,
      obscured: o.obscured ?? false,
      notes: o.description || null,
      licence: o.license_code ?? null,
      observer: o.user.login,
      observerId: o.user.id,
      grade: o.quality_grade,
      taxon: (optedOut ? (o.community_taxon ?? o.taxon) : o.taxon) ?? null,
      photos: o.photos ?? [],
      location: o.location,
      identifications: (o.identifications ?? []).flatMap((i) => i.taxon ? [{
        id: i.id,
        userId: i.user.id,
        uuid: i.uuid,
        login: i.user.login,
        taxon: i.taxon,
        current: i.current,
        disagreement: i.disagreement ?? false,
        suggested: i.vision ?? false,
        createdAt: i.created_at,
        body: (!i.hidden && i.body) || null,
      }] : []),
      comments: (o.comments ?? []).filter((c) => c !== null)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
      signOnly: evidence.length > 0 && !evidence.some((a) => ITSELF.includes(a.controlled_value_id)),
    };
  });

/** Each result is read on its own, so that one this version cannot read does not hide the rest. */
const results = <T extends z.ZodType>(item: T) =>
  z.object({
    total_results: z.number(),
    results: z.array(z.unknown()).transform((all, context) => {
      const read = all.flatMap((raw): z.output<T>[] => {
        const one = item.safeParse(raw);
        return one.success ? [one.data] : [];
      });
      if (read.length === 0 && all.length > 0) context.addIssue('None of the results could be read');
      return read;
    }),
  });

export const packPage = results(observation);
/** Only the ids, so that a record that cannot be read is told apart from one that is gone. */
export const observationsPage = results(z.looseObject({ id: z.number() }));
export const taxaPage = results(taxon);
export const checklistPage = results(
  z.object({ count: z.number(), taxon: rawTaxon.extend({ default_photo: licensedPhoto }) })
    .transform((e): ChecklistEntry => ({ count: e.count, taxon: toTaxon(e.taxon), photo: e.taxon.default_photo ?? null })),
);
/** The first photo of each species that its licence lets others show. iNaturalist's main photo is often not one. */
export const taxonPhotosPage = results(
  z.object({ id: z.number(), taxon_photos: z.array(z.object({ photo: licensedPhoto })) })
    .transform((t) => ({ id: t.id, photo: t.taxon_photos.find((p) => p.photo)?.photo ?? null })),
);
export const placesPage = results(
  z.object({ place: z.object({ id: z.number(), display_name: z.string() }).nullish() }),
);
export const identified = z.object({ results: z.array(z.object({
  id: z.number(),
  uuid: z.guid().optional().catch(undefined),
  taxon: z.object({ id: z.number() }).optional().catch(undefined),
})).min(1) });
export const countPage = z.object({ total_results: z.number() });
export const mePage = results(z.object({ id: z.number(), login: z.string() }));

const TAXON_FIELDS = 'id:!t,name:!t,rank:!t,rank_level:!t,preferred_common_name:!t,ancestor_ids:!t';
const TAXON = `(${TAXON_FIELDS})`;
export const FIELDS = {
  taxon: TAXON,
  checklist: `(count:!t,taxon:(${TAXON_FIELDS},default_photo:(id:!t,url:!t,attribution:!t,license_code:!t)))`,
  taxonPhotos: '(id:!t,taxon_photos:(photo:(id:!t,url:!t,attribution:!t,license_code:!t)))',
  place: '(place:(id:!t,display_name:!t))',
  me: '(id:!t,login:!t)',
  observation:
    `(id:!t,uuid:!t,observed_on:!t,place_guess:!t,obscured:!t,location:!t,description:!t,license_code:!t,quality_grade:!t,` +
    `prefers_community_taxon:!t,user:(id:!t,login:!t,prefers_community_taxa:!t),taxon:${TAXON},` +
    `community_taxon:${TAXON},photos:(id:!t,url:!t,attribution:!t),identifications:(id:!t,uuid:!t,` +
    `current:!t,disagreement:!t,vision:!t,created_at:!t,body:!t,hidden:!t,user:(id:!t,login:!t),taxon:${TAXON}),` +
    `comments:(id:!t,uuid:!t,hidden:!t,created_at:!t,body:!t,user:(id:!t,login:!t)),` +
    `annotations:(controlled_attribute_id:!t,controlled_value_id:!t,vote_score:!t))`,
};
