/**
 * The kind of an image (photo, print, drawing ...) from what each source says about it,
 * and the kind of frame button that goes with it.
 */
import type { FrameKind, Kind } from '../schema.ts';

// ---------------------------------------------------------------------------------------------
// Archive records: Getty AAT type
// ---------------------------------------------------------------------------------------------

/** The seven type values of the archive records, by AAT number. */
const AAT_KINDS: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ['300046300', 'photo'],
  ['300026819', 'postcard'],
  ['300041273', 'print'],
  ['300028094', 'map'],
  ['300027221', 'poster'],
  ['300033973', 'drawing'],
  ['300034787', 'building-drawing'],
]);

const AAT_IRI = /^<?https?:\/\/vocab\.getty\.edu\/aat\/(\d+)\/?>?$/;

/** Kind of an archive record from its type address (`http://vocab.getty.edu/aat/300046300`). Unknown: `other`. */
export function kindFromAat(iri: string): Kind {
  if (typeof iri !== 'string') return 'other';
  const m = AAT_IRI.exec(iri.trim());
  return (m && AAT_KINDS.get(m[1])) || 'other';
}

// ---------------------------------------------------------------------------------------------
// Rijksmuseum: Dutch type labels, one to five per record
// ---------------------------------------------------------------------------------------------

/** When a record has several types, the first kind of this order wins. */
const RIJKS_KIND_ORDER: Kind[] = ['photo', 'postcard', 'painting', 'drawing', 'map', 'poster', 'print'];

/** Dutch type labels that say the object is a picture, per kind. */
const RIJKS_PICTURE_TYPES: Partial<Record<Kind, string[]>> = {
  photo: ['foto', 'stereofoto', 'kabinetfoto', 'carte-de-visite', 'daguerreotypie', 'negatief'],
  postcard: ['prentbriefkaart'],
  painting: ['schilderij'],
  drawing: ['tekening', 'schetsboekblad', 'aquarel'],
  map: ['kaart', 'plattegrond'],
  poster: ['affiche'],
  print: ['prent', 'fotomechanische afdruk', 'spotprent', 'boekillustratie', 'reproductie'],
};

/**
 * Dutch type labels of objects that are text, not a picture (text sheets, articles, poems ...).
 * A record with only such types is no picture. The list is here to say so; the answer does not
 * need it, because a record without a picture type is no picture either way.
 */
export const RIJKS_TEXT_TYPES: string[] = [
  'tekstblad', 'artikel', 'krantenknipsel', 'gedicht', 'handschrift', 'document', 'brief', 'overlijdensbericht',
  'uitnodiging', 'programma', 'entreebewijs', 'nieuwjaarswens', 'titelpagina', 'bladzijde', 'tekst',
];

const RIJKS_KIND_BY_LABEL: Map<string, Kind> = new Map(
  RIJKS_KIND_ORDER.flatMap((kind) => (RIJKS_PICTURE_TYPES[kind] ?? []).map((label) => [label, kind] as [string, Kind])),
);

function normaliseLabel(label: string): string {
  return label.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Kind of a Rijksmuseum object from its Dutch type labels. A whole label has to match.
 * `null` means "not a picture": only textual types (text sheet, article ...), or nothing recognised
 * (medal, album ...). A picture type next to a textual type keeps the record.
 */
export function kindFromRijksTypes(labels: string[]): Kind | null {
  const found = new Set<Kind>();
  for (const label of labels) {
    if (typeof label !== 'string') continue;
    const kind = RIJKS_KIND_BY_LABEL.get(normaliseLabel(label));
    if (kind) found.add(kind);
  }
  for (const kind of RIJKS_KIND_ORDER) {
    if (found.has(kind)) return kind;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Commons: the archive's document type line, categories, file type
// ---------------------------------------------------------------------------------------------

/** Values of the line "Documenttype ..." in the description of an archive file. */
const COMMONS_DOCUMENT_TYPES: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ['foto', 'photo'],
  ['prentbriefkaart', 'postcard'],
  ['prent', 'print'],
  ['tekening', 'drawing'],
  ['bouwtekening', 'building-drawing'],
  ['kaart', 'map'],
  ['affiche', 'poster'],
]);

/**
 * Categories that say what the file is, not what it shows. Only two forms count for the kinds
 * other than photo: "<kinds> in the Stadsarchief Amsterdam" and "<kinds> of Amsterdam". A press
 * photo in "Paintings by ..." or "Posters in the Netherlands" therefore stays a photo.
 * Checked in this order; photo and postcard first, because the rule for photos after 1945 hangs on them.
 */
const COMMONS_CATEGORY_KINDS: [Kind, RegExp][] = [
  ['postcard', /\bpostcards (?:in the stadsarchief amsterdam|of amsterdam)\b/],
  ['photo', /\bphotographs?\b/],
  ['building-drawing', /\bconstruction drawings (?:in the stadsarchief amsterdam|of amsterdam)\b/],
  ['map', /\bmaps (?:in the stadsarchief amsterdam|of amsterdam)\b/],
  ['poster', /\bposters (?:in the stadsarchief amsterdam|of amsterdam)\b/],
  ['painting', /\bpaintings (?:in the stadsarchief amsterdam|of amsterdam)\b/],
  ['drawing', /\bdrawings (?:in the stadsarchief amsterdam|of amsterdam)\b/],
  ['print', /\bprints (?:in the stadsarchief amsterdam|of amsterdam)\b/],
];

/** File types that are a picture made of pixels. */
const RASTER_MIME = new Set(['image/jpeg', 'image/tiff', 'image/png', 'image/gif', 'image/webp']);

/**
 * Kind of a Commons file. First the archive's own document type line, then the categories, and
 * when neither says anything: a photo. That is the careful answer, because a photo from 1946 on is
 * only sold after a check by hand. A file whose type is known and is no pixel picture is `other`.
 */
export function kindFromCommons(o: { documentType?: string; categories: string[]; mime: string }): Kind {
  const mime = typeof o.mime === 'string' ? o.mime.trim().toLowerCase() : '';
  if (mime !== '' && !RASTER_MIME.has(mime)) return 'other';

  if (typeof o.documentType === 'string') {
    const byLine = COMMONS_DOCUMENT_TYPES.get(normaliseLabel(o.documentType));
    if (byLine) return byLine;
  }

  const categories = (o.categories ?? [])
    .filter((c): c is string => typeof c === 'string')
    .map((c) => normaliseLabel(c.replace(/^category:/i, '').replace(/_/g, ' ')));
  for (const [kind, pattern] of COMMONS_CATEGORY_KINDS) {
    if (categories.some((c) => pattern.test(c))) return kind;
  }
  return 'photo';
}

// ---------------------------------------------------------------------------------------------
// Frame button
// ---------------------------------------------------------------------------------------------

const FRAME_KINDS: Record<Kind, FrameKind> = {
  photo: 'photo',
  postcard: 'print',
  print: 'print',
  map: 'print',
  poster: 'print',
  other: 'print',
  drawing: 'drawing',
  'building-drawing': 'drawing',
  painting: 'painting',
};

/** Which of the frame buttons ("Frame this photo", "... print", "... drawing", "... painting") an image gets. */
export function frameKindOf(kind: Kind): FrameKind {
  return FRAME_KINDS[kind] ?? 'print';
}
