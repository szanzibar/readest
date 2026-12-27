import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { getAPIBaseUrl } from '@/services/environment';
import { buildSelectionContext } from '@/services/dictionaries/contextDictionary';
import { isTranslationAvailable, resolveTargetLang } from '@/services/translators/utils';
import { vocabularyLang } from '@/services/vocabulary/entry';
import { sentenceAt } from '@/services/vocabulary/sentence';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useVocabularyStore } from '@/store/vocabularyStore';
import { eventDispatcher } from '@/utils/event';
import { fetchWithAuth } from '@/utils/fetch';
import { getLocale } from '@/utils/misc';
import { getWordRangeFromPoint, snapRangeToWords } from '@/utils/sel';
import { useFoliateEvents } from '@/app/reader/hooks/useFoliateEvents';
import { findContentAtPoint, toDocPoint } from '@/app/reader/utils/crossDocSelection';
import { toParentViewportPoint } from '@/app/reader/utils/annotatorUtil';
import { labelAt, openGap } from './label';
import {
  knownForms,
  lookedUpForms,
  formFinder,
  lookedUpSpots,
  markKnown,
  phraseAround,
  savedTranslation,
  setKnown,
  type Spot,
  underline,
  undoLookup,
} from './words';

interface Overlayer {
  add: (key: string, range: Range, draw: ReturnType<typeof labelAt>) => void;
  remove: (key: string) => void;
  redraw: () => void;
}

interface Label {
  key: string;
  range: Range;
  overlayer: Overlayer;
  closeGap?: () => void;
  /** Set once its words are part of a longer phrase, so they aren't saved on their own. */
  isJoined?: boolean;
  undo?: () => void;
}

const ask = async <T>(body: object): Promise<T> => {
  const response = await fetchWithAuth(`${getAPIBaseUrl()}/lookup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  return response.json();
};

const SOFT_HYPHEN = /\u00ad/g;
// Longer selections are passages to understand, not phrases to recognize elsewhere.
const MAX_PHRASE_WORDS = 8;
// A tap this close to the page's side turns it. Margins alone are too thin for a thumb on a phone.
const EDGE = 24;

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

const HAS_WORD = /[\p{L}\p{N}]/u;
const ENDS_PHRASE = /[\p{L}\p{N}.!?…]/u;

/** Leaves out the spaces and punctuation a drag picks up at either end. */
const trimToWords = (range: Range) => {
  const text = range.toString();
  const start = text.search(HAS_WORD);
  const end = text.length - text.search(/[^\p{L}\p{M}\p{N}]*$/u);
  const { startContainer, startOffset, endContainer, endOffset } = range;
  if (startContainer.nodeType === Node.TEXT_NODE) {
    const length = startContainer.nodeValue!.length;
    range.setStart(startContainer, Math.min(startOffset + start, length));
  }
  if (endContainer.nodeType === Node.TEXT_NODE) {
    range.setEnd(endContainer, Math.max(endOffset - end, 0));
  }
};

// A fingertip lands beside a thin word, or in the gap to the next one or the next line.
const isOn = (range: Range, { x, y }: { x: number; y: number }) =>
  [...range.getClientRects()].some(({ left, right, top, bottom, height }) => {
    const slack = height * 0.3;
    return x >= left - slack && x <= right + slack && y >= top - slack && y <= bottom + slack;
  });

/**
 * Translates a tapped word or a selected phrase as its sentence means it, in a label above it, and
 * underlines what was translated before. It stands behind the reader's Instant Translate switch.
 * Call it before useTextSelector, whose tap handling comes first that way.
 */
export const useLookup = (
  bookKey: string,
  contentEpoch: number,
  showToolbar: (range: Range) => void,
) => {
  const _ = useTranslation();
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const view = getView(bookKey);
  const lang = vocabularyLang(getBookData(bookKey)?.book?.primaryLanguage);

  const lookup = useMemo(() => {
    let labels: Label[] = [];
    // Labels turned away from, whose gap stays open while it lies before the page.
    let held: Label[] = [];
    let count = 0;
    let touch: { doc: Document | null; x: number; y: number } | undefined;

    const onTouch = ({ view, touches }: TouchEvent) => {
      const { clientX: x, clientY: y } = touches[0]!;
      touch = { doc: view?.document ?? null, x, y };
    };

    // Chrome drops the word a drag starts on when the finger passes back over it on its way to the
    // next line.
    const includeTouched = (range: Range) => {
      const doc = range.startContainer.ownerDocument!;
      const touched = touch;
      // Once, so a word the reader drags out of the selection doesn't come back.
      touch = undefined;
      if (touched?.doc !== doc) return;
      const word = getWordRangeFromPoint(doc, touched.x, touched.y, lang);
      if (!word) return;
      const between = doc.createRange();
      if (range.comparePoint(word.startContainer, word.startOffset) < 0) {
        between.setStart(word.endContainer, word.endOffset);
        between.setEnd(range.startContainer, range.startOffset);
        if (!HAS_WORD.test(`${between}`)) range.setStart(word.startContainer, word.startOffset);
      } else if (range.comparePoint(word.endContainer, word.endOffset) > 0) {
        between.setStart(range.endContainer, range.endOffset);
        between.setEnd(word.startContainer, word.startOffset);
        if (!HAS_WORD.test(`${between}`)) range.setEnd(word.endContainer, word.endOffset);
      }
    };

    const close = (label: Label) => {
      labels = labels.filter((open) => open !== label);
      held = held.filter((open) => open !== label);
      label.overlayer.remove(label.key);
      label.closeGap?.();
    };

    const isEnabled = () => {
      const settings = getViewSettings(bookKey);
      const book = getBookData(bookKey)?.book;
      return (
        !!settings?.enableAnnotationQuickActions &&
        settings.annotationQuickAction === 'translate' &&
        isTranslationAvailable(book, settings.translateTargetLang)
      );
    };

    const spotOf = (range: Range): Spot & { text: string } => {
      const text = range.toString().replace(SOFT_HYPHEN, '').replace(/\s+/g, ' ').trim();
      return {
        text,
        sentence: sentenceAt(range) || text,
        bookHash: getBookData(bookKey)?.book?.hash,
      };
    };

    const translate = async (label: Label, index: number) => {
      const { range } = label;
      const book = getBookData(bookKey)?.book;
      const from = book?.primaryLanguage;
      const draw = (text: string) => {
        if (labels.includes(label)) {
          label.closeGap?.();
          label.closeGap = openGap(range, text, () => label.overlayer.redraw());
          label.overlayer.add(
            label.key,
            range,
            labelAt(text, () => showToolbar(range)),
          );
        }
      };
      const spot = spotOf(range);
      const saved = savedTranslation(lang, spot);
      if (saved) {
        draw(saved.translation);
        label.undo = undoLookup(saved.word, lang);
        // A word the reader asks about again is not known after all.
        setKnown(saved.word, lang, false);
        return;
      }
      draw('…');
      try {
        const { text } = spot;
        const { before, after } = buildSelectionContext(range);
        const target = getViewSettings(bookKey)?.translateTargetLang;
        const { translation, lemma = text } = await ask<{ translation: string; lemma?: string }>({
          text,
          before: `${before} `,
          after: ` ${after}`,
          from,
          to: resolveTargetLang(target, book) || getLocale(),
        });
        draw(translation);
        if (label.isJoined || text.split(' ').length > MAX_PHRASE_WORDS) return;
        label.undo = undoLookup(lemma, lang);
        const cfi = getView(bookKey)?.getCFI(index, range);
        const record = (forms?: string[]) =>
          useVocabularyStore.getState().recordLookup({
            word: lemma,
            lang,
            occurrence: {
              ...spot,
              translation,
              forms,
              bookTitle: book?.title,
              bookAuthor: book?.author,
              cfi,
              at: Date.now(),
            },
          });
        const forms = knownForms(lemma, lang);
        record(forms);
        setKnown(lemma, lang, false);
        // The reader need not wait for these, and the next lookup of the word asks again.
        if (!forms && !/\s/.test(lemma)) {
          ask<{ forms: string[] }>({ lemma, from }).then(
            (reply) => {
              if (!label.isJoined) record(reply.forms);
            },
            (error) => console.warn('Could not list the forms', error),
          );
        }
      } catch (error) {
        console.warn('Lookup failed', error);
        const wasOpen = labels.includes(label);
        close(label);
        const signedOut =
          error instanceof Error &&
          ['Not authenticated', 'NOT_AUTHENTICATED'].includes(error.message);
        if (wasOpen) {
          eventDispatcher.dispatch('toast', {
            type: 'error',
            message: signedOut ? _('Sign in to translate.') : _('Could not translate.'),
          });
        }
      }
    };

    /** Opens a translation above the words in `selected`; false where there is nothing to translate. */
    const open = (selected: Range): boolean => {
      const range = selected.cloneRange();
      snapRangeToWords(range);
      includeTouched(range);
      if (!isEnabled() || !/\p{L}/u.test(range.toString())) return false;
      trimToWords(range);
      const doc = range.startContainer.ownerDocument;
      const content = getView(bookKey)
        ?.renderer.getContents()
        .find((c) => c.doc === doc);
      if (!content?.overlayer || content.index == null) return false;
      for (const label of [...labels, ...held]) {
        const other = label.range;
        if (
          other.startContainer.ownerDocument === doc &&
          range.comparePoint(other.endContainer, other.endOffset) >= 0 &&
          range.comparePoint(other.startContainer, other.startOffset) <= 0
        ) {
          close(label);
        }
      }
      const label = {
        key: `lookup-${++count}`,
        range,
        overlayer: content.overlayer as Overlayer,
      };
      labels.push(label);
      void translate(label, content.index);
      return true;
    };

    /** Widens `range` over the open translations right next to it, whose words it replaces. */
    const joinNeighbours = (range: Range) => {
      const doc = range.startContainer.ownerDocument!;
      for (const label of labels) {
        const other = label.range;
        if (other.startContainer.ownerDocument !== doc) continue;
        const isAfter = range.compareBoundaryPoints(Range.START_TO_START, other) > 0;
        const [first, second] = isAfter ? [other, range] : [range, other];
        const between = doc.createRange();
        between.setStart(first.endContainer, first.endOffset);
        between.setEnd(second.startContainer, second.startOffset);
        if (ENDS_PHRASE.test(`${between}`)) continue;
        if (isAfter) range.setStart(other.startContainer, other.startOffset);
        if (range.compareBoundaryPoints(Range.END_TO_END, other) < 0) {
          range.setEnd(other.endContainer, other.endOffset);
        }
        label.isJoined = true;
        label.undo?.();
      }
      return range;
    };

    const tap = (event: CustomEvent): boolean => {
      const { bookKey: tapped, windowX, windowY } = event.detail ?? {};
      const contents = getView(bookKey)?.renderer.getContents();
      // A tap with the bars up hides them.
      if (tapped !== bookKey || !contents || useReaderStore.getState().hoveredBookKey) return false;
      const page = getView(bookKey)!.renderer as unknown as HTMLElement;
      const { left, right } = page.getBoundingClientRect();
      if (windowX < left + EDGE || windowX > right - EDGE) return false;
      const doc = findContentAtPoint(contents, { x: windowX, y: windowY })?.doc;
      const point = doc && toDocPoint(doc, { x: windowX, y: windowY });
      if (!point) return false;
      const label = labels.find(
        ({ range }) => range.startContainer.ownerDocument === doc && isOn(range, point),
      );
      if (label) {
        close(label);
        return true;
      }
      const word = getWordRangeFromPoint(doc, point.x, point.y, lang);
      // Beside the text the nearest word is found too, but a tap there turns the page.
      if (!word || !isOn(word, point)) return false;
      return open(joinNeighbours((phraseAround(doc, word) ?? word).cloneRange()));
    };

    const closeTurnedAway = () => {
      const page = getView(bookKey)?.renderer as unknown as
        | (HTMLElement & { scrolled: boolean })
        | undefined;
      if (!page) return;
      const { left, right, top, bottom } = page.getBoundingClientRect();
      const centers = (range: Range) => {
        const doc = range.startContainer.ownerDocument;
        return doc?.defaultView
          ? [...range.getClientRects()].map((rect) =>
              toParentViewportPoint(
                doc,
                (rect.left + rect.right) / 2,
                (rect.top + rect.bottom) / 2,
              ),
            )
          : [];
      };
      for (const label of labels) {
        // A word can run on to the next page.
        const isOnPage = centers(label.range).some(
          ({ x, y }) => x >= left && x <= right && y >= top && y <= bottom,
        );
        if (!isOnPage) {
          labels = labels.filter((open) => open !== label);
          held.push(label);
          label.overlayer.remove(label.key);
        }
      }
      // A gap closing before the page pulls the page's first lines back on to the page before it.
      for (const label of [...held]) {
        const first = centers(label.range)[0];
        const isBefore =
          !!first &&
          (page.scrolled ? first.y < top : page.dir === 'rtl' ? first.x > right : first.x < left);
        if (!isBefore) close(label);
      }
    };

    const wordAt = (range: Range) => savedTranslation(lang, spotOf(range));

    return {
      open,
      tap,
      onTouch,
      closeTurnedAway,
      isLookedUp: (range: Range) => wordAt(range)?.isKnown === false,
      markKnown: (range: Range) => {
        const { word } = wordAt(range) ?? {};
        if (!word) return;
        markKnown(word, lang, spotOf(range).text);
        for (const label of labels) if (wordAt(label.range)?.isKnown) close(label);
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, lang]);

  useEffect(() => {
    eventDispatcher.onSync('iframe-single-click', lookup.tap);
    return () => eventDispatcher.offSync('iframe-single-click', lookup.tap);
  }, [lookup]);

  const looked = useRef({
    forms: [] as string[],
    spots: [] as string[],
    find: formFinder([]),
  });
  const prepare = (doc: Document, index: number) => {
    doc.addEventListener('touchstart', lookup.onTouch, { passive: true });
    const spots = looked.current.spots.flatMap((cfi) => {
      const spot = view?.resolveCFI(cfi);
      const range = spot?.index === index && spot.anchor(doc);
      return range && 'startContainer' in range ? [range] : [];
    });
    underline(doc, looked.current.find, spots);
  };
  useFoliateEvents(view, {
    onLoad: (event: Event) => {
      const { doc, index } = (event as CustomEvent).detail;
      prepare(doc, index);
    },
    onRelocate: lookup.closeTurnedAway,
  });

  const bookHash = getBookData(bookKey)?.book?.hash;
  useEffect(() => {
    const refresh = (forms: string[], spots: string[]) => {
      looked.current = { forms, spots, find: formFinder(forms) };
      for (const { doc, index } of view?.renderer.getContents() ?? []) {
        if (index != null) prepare(doc, index);
      }
    };
    refresh(lookedUpForms(lang), lookedUpSpots(lang, bookHash));
    return useVocabularyStore.subscribe((state, previous) => {
      if (state.version === previous.version) return;
      const forms = lookedUpForms(lang);
      const spots = lookedUpSpots(lang, bookHash);
      if (!sameList(forms, looked.current.forms) || !sameList(spots, looked.current.spots)) {
        refresh(forms, spots);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, lang, bookHash, contentEpoch]);

  return lookup;
};
