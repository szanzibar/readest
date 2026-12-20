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
import { labelAt } from './label';
import {
  isLookedUp,
  lookedUpForms,
  markKnown,
  markUnknown,
  savedTranslation,
  underline,
} from './words';

interface Overlayer {
  add: (key: string, range: Range, draw: ReturnType<typeof labelAt>) => void;
  remove: (key: string) => void;
}

interface Label {
  key: string;
  range: Range;
  overlayer: Overlayer;
}

interface Reply {
  translation: string;
  lemma: string;
  forms: string[];
}

const SOFT_HYPHEN = /\u00ad/g;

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
    let count = 0;

    const close = (label: Label) => {
      labels = labels.filter((open) => open !== label);
      label.overlayer.remove(label.key);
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

    const translate = async (label: Label, index: number | undefined) => {
      const { range } = label;
      const book = getBookData(bookKey)?.book;
      const settings = getViewSettings(bookKey);
      const draw = (text: string) => {
        if (labels.includes(label)) {
          label.overlayer.add(
            label.key,
            range,
            labelAt(text, () => showToolbar(range)),
          );
        }
      };
      const text = range.toString().replace(SOFT_HYPHEN, '').replace(/\s+/g, ' ').trim();
      const spot = { text, sentence: sentenceAt(range) || text, bookHash: book?.hash };

      const saved = savedTranslation(lang, spot);
      if (saved) {
        draw(saved.occurrence.translation!);
        markUnknown(saved.word, lang);
        return;
      }
      draw('…');
      try {
        const { before, after } = buildSelectionContext(range);
        const response = await fetchWithAuth(`${getAPIBaseUrl()}/lookup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            before: `${before} `,
            after: ` ${after}`,
            from: book?.primaryLanguage,
            to: resolveTargetLang(settings?.translateTargetLang, book) || getLocale(),
          }),
        });
        const { translation, lemma, forms }: Reply = await response.json();
        draw(translation);
        const word = /\s/.test(text) ? text : lemma;
        const occurrence = {
          ...spot,
          translation,
          forms,
          bookTitle: book?.title,
          bookAuthor: book?.author,
          cfi: index == null ? undefined : getView(bookKey)?.getCFI(index, range),
          at: Date.now(),
        };
        useVocabularyStore.getState().recordLookup({ word, lang, occurrence });
        markUnknown(word, lang);
      } catch (error) {
        console.warn('Lookup failed', error);
        close(label);
        const signedOut = error instanceof Error && error.message === 'Not authenticated';
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: signedOut ? _('Sign in to translate.') : _('Could not translate.'),
        });
      }
    };

    /** Opens a translation above the words in `selected`; false where there is nothing to translate. */
    const open = (selected: Range): boolean => {
      const range = selected.cloneRange();
      snapRangeToWords(range);
      if (!isEnabled() || !/\p{L}/u.test(range.toString())) return false;
      const doc = range.startContainer.ownerDocument;
      const content = getView(bookKey)
        ?.renderer.getContents()
        .find((c) => c.doc === doc);
      if (!content?.overlayer) return false;
      const label = {
        key: `lookup-${++count}`,
        range,
        overlayer: content.overlayer as Overlayer,
      };
      labels.push(label);
      void translate(label, content.index);
      return true;
    };

    const tap = (event: CustomEvent): boolean => {
      const { bookKey: tapped, windowX, windowY } = event.detail ?? {};
      const contents = getView(bookKey)?.renderer.getContents();
      // A tap with the bars up hides them.
      if (tapped !== bookKey || !contents || useReaderStore.getState().hoveredBookKey) return false;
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
      return !!word && isOn(word, point) && open(word);
    };

    const closeTurnedAway = () => {
      const page = getView(bookKey)?.renderer as unknown as HTMLElement | undefined;
      if (!page) return;
      const { left, right, top, bottom } = page.getBoundingClientRect();
      for (const label of labels) {
        const rect = label.range.getBoundingClientRect();
        const doc = label.range.startContainer.ownerDocument;
        const { x, y } = toParentViewportPoint(
          doc!,
          (rect.left + rect.right) / 2,
          (rect.top + rect.bottom) / 2,
        );
        if (!doc?.defaultView || x < left || x > right || y < top || y > bottom) close(label);
      }
    };

    return {
      open,
      tap,
      closeTurnedAway,
      isLookedUp: (text: string) => isLookedUp(text, lang),
      markKnown: (text: string) => {
        markKnown(text, lang);
        for (const label of labels) if (label.range.toString() === text) close(label);
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, lang]);

  useEffect(() => {
    eventDispatcher.onSync('iframe-single-click', lookup.tap);
    return () => eventDispatcher.offSync('iframe-single-click', lookup.tap);
  }, [lookup]);

  const forms = useRef<string[]>([]);
  useFoliateEvents(view, {
    onLoad: (event: Event) => underline((event as CustomEvent).detail.doc, forms.current),
    onRelocate: lookup.closeTurnedAway,
  });

  useEffect(() => {
    forms.current = [];
    const refresh = () => {
      const next = lookedUpForms(lang);
      if (next.join('\n') === forms.current.join('\n')) return;
      forms.current = next;
      for (const { doc } of view?.renderer.getContents() ?? []) underline(doc, next);
    };
    refresh();
    return useVocabularyStore.subscribe((state, previous) => {
      if (state.version !== previous.version) refresh();
    });
  }, [view, lang, contentEpoch]);

  return lookup;
};
