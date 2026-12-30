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

/**
 * Dutch type labels that say the object is a picture, per kind. The last labels of photo, drawing
 * and print were added after the first build: an instant photo ("direct-klaar foto"), a design
 * drawing ("ontwerptekening"), a costume print and a title print.
 */
const RIJKS_PICTURE_TYPES: Partial<Record<Kind, string[]>> = {
  photo: ['foto', 'stereofoto', 'kabinetfoto', 'carte-de-visite', 'daguerreotypie', 'negatief', 'direct-klaar foto'],
  postcard: ['prentbriefkaart'],
  painting: ['schilderij'],
  drawing: ['tekening', 'schetsboekblad', 'aquarel', 'ontwerptekening'],
  map: ['kaart', 'plattegrond'],
  poster: ['affiche'],
  print: ['prent', 'fotomechanische afdruk', 'spotprent', 'boekillustratie', 'reproductie', 'kostuumprent', 'titelprent'],
};

/**
 * Dutch type labels of objects that are text, not a picture (text sheets, articles, poems ...).
 * A record with only such types is no picture. A record that has one of them next to a picture
 * type is a picture, unless its title says it is a text: see `titleNamesText`.
 */
export const RIJKS_TEXT_TYPES: string[] = [
  'tekstblad', 'artikel', 'krantenknipsel', 'gedicht', 'handschrift', 'document', 'brief', 'overlijdensbericht',
  'uitnodiging', 'programma', 'entreebewijs', 'nieuwjaarswens', 'titelpagina', 'bladzijde', 'tekst',
];

const RIJKS_TEXT_TYPE_SET: ReadonlySet<string> = new Set(RIJKS_TEXT_TYPES);

/**
 * Words that open the title of a museum record that is a text: "Tekstblad met de namen van ...",
 * "Artikel over ...", "Aankondiging van ...". Each of them was read in the titles of the museum's
 * Amsterdam records; a word is only here when the titles that open with it were text every time.
 * Left out on purpose, because many of those sheets are a picture with words under it: obituary
 * ("Overlijdensbericht met een portret van ..."), New Year's wish, title page, invitation, programme.
 */
const TEXT_TITLE_WORDS: string[] = [
  'tekstblad', 'tekstbladen', 'tekst', 'teksten', 'artikel', 'artikelen', 'artikels', 'krantenknipsel', 'krantenknipsels',
  'aankondiging', 'aankondigingen', 'bekendmaking', 'bekendmakingen', 'oproep', 'bericht', 'berichten',
  'verklaring', 'beschrijving', 'verslag', 'lijst',
];

/** A count in front of the word: "Twee artikels over ...", "Drie artikelen over ...". */
const TITLE_COUNT = String.raw`(?:(?:twee|drie|vier|vijf|zes|zeven|acht|negen|tien|enkele|diverse|verschillende|\d+)\s+)?`;

const TEXT_TITLE = new RegExp(String.raw`^\s*${TITLE_COUNT}(?:${TEXT_TITLE_WORDS.join('|')})(?![\p{L}\p{N}-])`, 'iu');

/**
 * The title goes on to say that a picture comes with the text: "... met een portret", "... en
 * portretten van de winnaars", "... met drie gezichten op ...", "... met afbeeldingen van ...",
 * "Artikel en kaart ...". The picture word has to follow "met" or "en" within two words, so that an
 * article about a portrait, or the announcement of a performance, stays a text.
 */
const TITLE_ADDS_PICTURE =
  /(?<![\p{L}\p{N}])(?:met|en)\s+(?:[\p{L}\p{N}-]+\s+){0,2}(?:groeps)?(?:portret|portretten|gezicht|gezichten|afbeelding|afbeeldingen|illustratie|illustraties|kaart|kaarten|plattegrond|plattegronden)(?![\p{L}\p{N}])/iu;

/**
 * Says whether the title of a museum record names a text and no picture: it opens with one of the
 * words above and does not add that a portrait, a view, a picture or a map comes with it.
 */
export function titleNamesText(title: string): boolean {
  if (typeof title !== 'string') return false;
  const opening = TEXT_TITLE.exec(title);
  if (!opening) return false;
  return !TITLE_ADDS_PICTURE.test(title.slice(opening[0].length));
}

const RIJKS_KIND_BY_LABEL: Map<string, Kind> = new Map(
  RIJKS_KIND_ORDER.flatMap((kind) => (RIJKS_PICTURE_TYPES[kind] ?? []).map((label) => [label, kind] as [string, Kind])),
);

function normaliseLabel(label: string): string {
  return label.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Kind of a Rijksmuseum object from its Dutch type labels. A whole label has to match.
 * `null` means "not a picture": only textual types (text sheet, article ...), or nothing recognised
 * (medal, album ...). A picture type next to a textual type keeps the record as that picture.
 *
 * With the title of the record: a record that has a textual type next to a picture type, and whose
 * own title says it is a text ("Tekstblad ...", "Artikel over ..."), is `other`. It stays in the
 * record file and is kept off the map as "not a picture". The labels alone cannot tell: most of
 * the records with both kinds of type are a picture with words under or around it (a view on a
 * book page, a portrait in a newspaper cutting, an engraved title page, a New Year's wish with a
 * print), so they are not all set aside.
 */
export function kindFromRijksTypes(labels: string[], title?: string): Kind | null {
  const found = new Set<Kind>();
  let textType = false;
  for (const label of labels) {
    if (typeof label !== 'string') continue;
    const name = normaliseLabel(label);
    const kind = RIJKS_KIND_BY_LABEL.get(name);
    if (kind) found.add(kind);
    else if (RIJKS_TEXT_TYPE_SET.has(name)) textType = true;
  }
  for (const kind of RIJKS_KIND_ORDER) {
    if (found.has(kind)) return textType && title !== undefined && titleNamesText(title) ? 'other' : kind;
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
 * Categories that say what the file is, not what it shows. Read on the name in lower case,
 * without "Category:". Only two forms count for the kinds other than photo: "<kinds> in the
 * Stadsarchief Amsterdam" and "<kinds> of Amsterdam". A press photo in "Paintings by ..." or
 * "Posters in the Netherlands" therefore stays a photo.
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

/** A century, a decade or a year in front of the kind word: "17th-century ", "1750s ", "1663 ". */
const PERIOD = String.raw`(?:\d{1,2}(?:st|nd|rd|th)[- ]century |\d{4}s? )?`;

/**
 * Categories by subject, asked only when nothing above answered: a name that opens with
 * "Engravings of", "Etchings of", "Prints of", "Drawings of" or "Paintings of" ("Etchings of
 * bridges", "Drawings of Dam Square, Amsterdam", "Paintings of the Royal Palace of Amsterdam"),
 * with at most a century, decade or year in front. Such a category is filled with the works
 * themselves, so the file is no photo. The kind word has to open the name: "Albumen prints of ..."
 * are photographs and "Architectural drawings of ..." is another kind.
 *
 * These names are less exact than the archive's own. Among the archive's files some drawings also
 * sit in "Prints of ..." or "Paintings of ..." (a watercolour is filed under both), and a file with
 * "Drawings of ..." next to one of the others is a drawing. Hence the order here: drawing first.
 */
const COMMONS_SUBJECT_CATEGORY_KINDS: [Kind, RegExp][] = [
  ['drawing', new RegExp(String.raw`^${PERIOD}drawings of \S`)],
  ['painting', new RegExp(String.raw`^${PERIOD}paintings of \S`)],
  ['print', new RegExp(String.raw`^${PERIOD}(?:engravings|etchings|prints) of \S`)],
];

/** File types that are a picture made of pixels. */
const RASTER_MIME = new Set(['image/jpeg', 'image/tiff', 'image/png', 'image/gif', 'image/webp']);

/**
 * Kind of a Commons file. First the archive's own document type line, then the categories that
 * name the kind of file, then the categories by subject ("Engravings of ...", "Drawings of ...",
 * "Paintings of ..."), and when none says anything: a photo. That is the careful answer, because a
 * photo from 1946 on is only sold after a check by hand. A file whose type is known and is no
 * pixel picture is `other`.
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
  for (const table of [COMMONS_CATEGORY_KINDS, COMMONS_SUBJECT_CATEGORY_KINDS]) {
    for (const [kind, pattern] of table) {
      if (categories.some((c) => pattern.test(c))) return kind;
    }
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
