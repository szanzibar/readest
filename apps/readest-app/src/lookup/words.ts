import { entryId, normalizeWordKey } from '@/services/vocabulary/entry';
import type { VocabularyEntry, VocabularyOccurrence } from '@/services/vocabulary/types';
import { namePattern, startsWord } from '@/services/xray/names';
import { useVocabularyStore } from '@/store/vocabularyStore';

// The words and phrases we translated in place. They live in the vocabulary, which syncs: each
// translation is an occurrence, and a word marked Mastered is one the reader knows.

export type Spot = Pick<VocabularyOccurrence, 'text' | 'sentence' | 'bookHash'>;

const SOFT_HYPHEN = /\u00ad/g;
const WORD = /[\p{L}\p{M}\p{N}\u00ad]+/gu;
const CLAUSE_END = /[.,;:!?…()»«›‹"“”„–—]/;
/** Between a verb and its separated prefix, as in "hörte … auf". */
const SPLIT = ' … ';

const entriesOf = (lang: string): VocabularyEntry[] =>
  Object.values(useVocabularyStore.getState().entries).filter(
    (entry) => entry.lang === lang && !entry.deletedAt,
  );

const lookedUp = (lang: string) => entriesOf(lang).filter((entry) => entry.state !== 'mastered');

/** Every form to underline in a book in `lang`, a separable verb's as "hörte … auf". */
export const lookedUpForms = (lang: string): string[] => [
  ...new Set(
    lookedUp(lang)
      .flatMap(({ word, occurrences }) =>
        occurrences.flatMap(({ text, translation, forms }) => {
          if (!text || !translation) return [];
          // No forms at all for a word every reader knows, like an article.
          if (/\s/.test(text)) return [text];
          return forms?.length === 0 ? [] : [word, ...(forms ?? [])];
        }),
      )
      .flatMap((form) => {
        const [verb, prefix] = form.split(SPLIT);
        return prefix ? [form, prefix + verb] : [form];
      })
      // A sentence can start with it.
      .flatMap((form) => [form, form.charAt(0).toUpperCase() + form.slice(1)]),
  ),
];

/** Where in this book something was translated, to underline that very spot whatever its form. */
export const lookedUpSpots = (lang: string, bookHash: string | undefined): string[] =>
  lookedUp(lang).flatMap(({ occurrences }) =>
    occurrences.flatMap((o) => (o.translation && o.bookHash === bookHash && o.cfi) || []),
  );

/** The forms an earlier lookup of `word` found. */
export const knownForms = (word: string, lang: string): string[] | undefined =>
  entriesOf(lang)
    .find((entry) => entry.word === word)
    ?.occurrences.find(({ forms }) => forms)?.forms;

/**
 * The saved translation of `text` in this sentence. A word that stands twice in one sentence with
 * two meanings gets the first one's, which is rare enough to accept.
 */
export const savedTranslation = (
  lang: string,
  { text, sentence, bookHash }: Spot,
): { word: string; isKnown: boolean; translation: string } | undefined => {
  for (const { word, state, occurrences } of entriesOf(lang)) {
    const translation = occurrences.find(
      (o) => o.translation && o.text === text && o.sentence === sentence && o.bookHash === bookHash,
    )?.translation;
    if (translation) return { word, isKnown: state === 'mastered', translation };
  }
  return undefined;
};

export const setKnown = (word: string, lang: string, isKnown: boolean) => {
  const { entries, setState } = useVocabularyStore.getState();
  const id = entryId(lang, normalizeWordKey(word));
  if (entries[id] && (entries[id].state === 'mastered') !== isKnown) {
    setState(id, isKnown ? 'mastered' : 'none');
  }
};

/**
 * A function finding where `forms` stand in a text, as [start, end]. A verb form without its prefix
 * only counts when the prefix follows in the same clause. Words are looked up one by one, since a
 * pattern of thousands of forms takes seconds on an e-reader.
 */
export const formFinder = (forms: readonly string[]) => {
  const single = new Set<string>();
  const prefixes = new Map<string, string[]>();
  const phrases: string[] = [];
  for (const form of forms) {
    const [verb, prefix] = form.split(SPLIT);
    if (prefix) prefixes.set(verb!, [...(prefixes.get(verb!) ?? []), prefix]);
    else if (/[^\p{L}\p{M}\p{N}]/u.test(form)) phrases.push(form);
    else single.add(form);
  }
  const phrasePattern = phrases.length ? namePattern(phrases) : null;

  return (text: string): [number, number][] => {
    const found: [number, number][] = [];
    const words = [...text.matchAll(WORD)].map(({ 0: match, index }) => ({
      word: match.replace(SOFT_HYPHEN, ''),
      at: [index, index + match.length] as [number, number],
    }));
    for (const [i, { word, at }] of words.entries()) {
      if (single.has(word)) found.push(at);
      const wanted = prefixes.get(word);
      if (!wanted) continue;
      for (let j = i + 1; j < words.length; j++) {
        if (CLAUSE_END.test(text.slice(words[j - 1]!.at[1], words[j]!.at[0]))) break;
        if (wanted.includes(words[j]!.word)) {
          found.push(at, words[j]!.at);
          break;
        }
      }
    }
    for (const match of phrasePattern ? text.matchAll(phrasePattern) : []) {
      if (startsWord(text, match)) found.push([match.index, match.index + match[0].length]);
    }
    return found;
  };
};

const HIGHLIGHT = 'looked-up';
const STYLE_ID = 'readest-looked-up';

/** Underlines `forms` and `spots` in a section's text, without touching the book's DOM. */
export const underline = (doc: Document, forms: readonly string[], spots: readonly Range[]) => {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  // Missing in WebKit before 17.2: no underlines there.
  if (!win?.CSS?.highlights || !doc.body) return;
  const highlight = new win.Highlight(...spots);
  const find = formFinder(forms);
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const [start, end] of find(node.nodeValue ?? '')) {
      const range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      highlight.add(range);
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

/** The underlined phrase that `word` is part of. */
export const phraseAround = (doc: Document, word: Range): Range | undefined => {
  const underlined = [...(doc.defaultView?.CSS?.highlights?.get(HIGHLIGHT) ?? [])] as Range[];
  return underlined.find(
    (range) =>
      /\s/.test(range.toString()) &&
      range.comparePoint(word.startContainer, word.startOffset) === 0 &&
      range.comparePoint(word.endContainer, word.endOffset) === 0,
  );
};
