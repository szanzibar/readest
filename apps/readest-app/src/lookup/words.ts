import { entryId, normalizeWordKey } from '@/services/vocabulary/entry';
import type { VocabularyEntry, VocabularyOccurrence } from '@/services/vocabulary/types';
import { namePattern, startsWord } from '@/services/xray/names';
import { useVocabularyStore } from '@/store/vocabularyStore';

// The words and phrases we translated in place. They live in the vocabulary, which syncs: each
// translation is an occurrence, and a word marked Mastered is one the reader knows.

const entriesOf = (lang: string): VocabularyEntry[] =>
  Object.values(useVocabularyStore.getState().entries).filter(
    (entry) => entry.lang === lang && !entry.deletedAt,
  );

const formsOf = (entry: VocabularyEntry): string[] =>
  entry.state === 'mastered'
    ? []
    : entry.occurrences.flatMap(({ text, translation, forms }) =>
        text && translation ? [entry.word, text, ...(forms ?? [])] : [],
      );

/** Every form to underline in a book in `lang`. */
export const lookedUpForms = (lang: string): string[] => [
  ...new Set(
    entriesOf(lang)
      .flatMap(formsOf)
      // A sentence can start with it.
      .flatMap((form) => [form, form.charAt(0).toUpperCase() + form.slice(1)]),
  ),
];

/** The looked up words `text` is a form of. */
const entriesWith = (text: string, lang: string): VocabularyEntry[] => {
  const key = normalizeWordKey(text);
  return entriesOf(lang).filter((entry) =>
    formsOf(entry).some((form) => normalizeWordKey(form) === key),
  );
};

export const isLookedUp = (text: string, lang: string) => entriesWith(text, lang).length > 0;

export const markKnown = (text: string, lang: string) => {
  for (const { id } of entriesWith(text, lang)) {
    useVocabularyStore.getState().setState(id, 'mastered');
  }
};

/** A word the reader asks about again is not known after all. */
export const markUnknown = (word: string, lang: string) => {
  const { entries, setState } = useVocabularyStore.getState();
  const id = entryId(lang, normalizeWordKey(word));
  if (entries[id]?.state === 'mastered') setState(id, 'none');
};

/**
 * The saved translation of `text` in this sentence. A word that stands twice in one sentence with
 * two meanings gets the first one's, which is rare enough to accept.
 */
export const savedTranslation = (
  lang: string,
  { text, sentence, bookHash }: Pick<VocabularyOccurrence, 'text' | 'sentence' | 'bookHash'>,
): { word: string; occurrence: VocabularyOccurrence } | undefined => {
  for (const { word, occurrences } of entriesOf(lang)) {
    const occurrence = occurrences.find(
      (o) => o.translation && o.text === text && o.sentence === sentence && o.bookHash === bookHash,
    );
    if (occurrence) return { word, occurrence };
  }
  return undefined;
};

const HIGHLIGHT = 'looked-up';
const STYLE_ID = 'readest-looked-up';

/** Underlines `forms` in a section's text, without touching the book's DOM. */
export const underline = (doc: Document, forms: readonly string[]) => {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  // Missing in WebKit before 17.2: no underlines there.
  if (!win?.CSS?.highlights || !doc.body) return;
  const highlight = new win.Highlight();
  if (forms.length) {
    const pattern = namePattern(forms);
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue ?? '';
      for (const match of text.matchAll(pattern)) {
        if (!startsWord(text, match)) continue;
        const range = doc.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        highlight.add(range);
      }
    }
  }
  win.CSS.highlights.set(HIGHLIGHT, highlight);
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `::highlight(${HIGHLIGHT}) { text-decoration: underline 1px; text-underline-offset: 0.2em; }`;
    doc.head.append(style);
  }
};
