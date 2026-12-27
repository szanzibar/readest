import { renderHook } from '@testing-library/react';
import * as CFI from 'foliate-js/epubcfi.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { Renderer } from '@/types/view';
import { eventDispatcher } from '@/utils/event';
import { useVocabularyStore } from '@/store/vocabularyStore';

const mock = vi.hoisted(() => ({
  view: null as unknown,
  answer: async (_asked: { text?: string; lemma?: string }): Promise<unknown> => ({
    translation: 'Eine lange Übersetzung. '.repeat(14),
    lemma: 'Hund',
  }),
  book: { hash: 'b1', primaryLanguage: 'de', format: 'EPUB' },
  settings: {
    enableAnnotationQuickActions: true,
    annotationQuickAction: 'translate',
    translateTargetLang: 'en',
  },
}));
vi.mock('@/store/readerStore', () => {
  const state = { getView: () => mock.view, getViewSettings: () => mock.settings };
  return {
    useReaderStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
      getState: () => ({ ...state, hoveredBookKey: null }),
    }),
  };
});
vi.mock('@/store/bookDataStore', () => {
  const state = { getBookData: () => ({ book: mock.book }) };
  return { useBookDataStore: (select: (s: typeof state) => unknown) => select(state) };
});
vi.mock('@/utils/fetch', () => ({
  fetchWithAuth: async (_url: string, { body }: { body: string }) => {
    const { answer } = mock;
    return { json: () => answer(JSON.parse(body)) };
  },
}));

import { useLookup } from '@/lookup/useLookup';

beforeAll(async () => {
  await page.viewport(1000, 800);
  await import('foliate-js/paginator.js');
});

let paginator: Renderer;
const answer = mock.answer;
afterEach(() => {
  mock.answer = answer;
});
const urls: string[] = [];
const overlayer = { add: vi.fn(), remove: vi.fn(), redraw: vi.fn() };
const afterPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

// Opens a chapter of one-line paragraphs, "Zeile 001 …", on a page of its own width.
const open = async (flow: 'paginated' | 'scrolled') => {
  paginator = document.createElement('foliate-paginator') as Renderer;
  Object.assign(paginator.style, {
    width: '600px',
    height: '400px',
    position: 'absolute',
    top: '0',
    left: '0',
  });
  for (const side of ['top', 'right', 'bottom', 'left'])
    paginator.setAttribute(`margin-${side}`, '16px');
  paginator.setAttribute('max-column-count', '1');
  paginator.setAttribute('flow', flow);
  document.body.append(paginator);
  const lines = Array.from(
    { length: 200 },
    (_, n) => `<p>Zeile ${String(n + 1).padStart(3, '0')}: der Hund lief durch den Wald.</p>`,
  ).join('\n');
  const html = `<!doctype html><html><head><style>html,body{margin:0}p{margin:0;font:16px/20px sans-serif}</style></head><body>${lines}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  urls.push(url);
  paginator.open({
    dir: 'ltr',
    sections: [{ id: 's', linear: 'yes', size: html.length, load: async () => url }],
  } as unknown as Parameters<Renderer['open']>[0]);
  await paginator.goTo({ index: 0, anchor: 0 });
  const getContents = paginator.getContents.bind(paginator);
  paginator.getContents = () => getContents().map((c) => ({ ...c, overlayer })) as never;
  mock.view = {
    renderer: paginator,
    getCFI: () => 'epubcfi(/6/2)',
    resolveCFI: () => undefined,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
};

const doc = () => paginator.getContents()[0]!.doc;

// The numbers of the lines on the page, by where each stands in the window.
const visible = () => {
  const frame = doc().defaultView!.frameElement!.getBoundingClientRect();
  const page = paginator.getBoundingClientRect();
  return [...doc().querySelectorAll('p')]
    .filter((p) => {
      const { left, right, top, bottom } = p.getBoundingClientRect();
      const x = frame.left + (left + right) / 2;
      const y = frame.top + (top + bottom) / 2;
      return x >= page.left && x <= page.right && y >= page.top && y <= page.bottom;
    })
    .map((p) => Number(p.textContent!.slice(6, 9)));
};

const lookUp = async (line: number) => {
  const { result } = renderHook(() => useLookup('book', 0, () => {}));
  const text = doc().querySelectorAll('p')[line - 1]!.firstChild!;
  const range = doc().createRange();
  range.setStart(text, text.nodeValue!.indexOf('Hund'));
  range.setEnd(text, text.nodeValue!.indexOf('Hund') + 4);
  expect(result.current.open(range)).toBe(true);
  await vi.waitFor(() => expect(overlayer.add).toHaveBeenCalledTimes(2), { timeout: 5000 });
  await afterPaint();
  return result.current;
};

describe('a lookup that fails', () => {
  const toast = vi.fn();
  beforeEach(() => {
    toast.mockClear();
    eventDispatcher.on('toast', toast);
  });
  afterEach(() => {
    eventDispatcher.off('toast', toast);
    paginator.remove();
  });

  const failToLookUp = async (turnPage: boolean) => {
    await open('paginated');
    const failure = Promise.withResolvers<never>();
    mock.answer = () => failure.promise;
    const { result } = renderHook(() => useLookup('book', 0, () => {}));
    const text = doc().querySelectorAll('p')[0]!.firstChild!;
    const range = doc().createRange();
    range.setStart(text, text.nodeValue!.indexOf('Hund'));
    range.setEnd(text, text.nodeValue!.indexOf('Hund') + 4);
    result.current.open(range);
    if (turnPage) {
      await paginator.next();
      result.current.closeTurnedAway();
    }
    failure.reject(new Error('NOT_AUTHENTICATED'));
    await afterPaint();
  };

  it('tells a signed-out reader to sign in', async () => {
    await failToLookUp(false);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0]![0].detail.message).toBe('Sign in to translate.');
  });

  it('says nothing to a reader who has turned away from it', async () => {
    await failToLookUp(true);
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('a page turn with a lookup open', () => {
  beforeEach(() => {
    overlayer.add.mockClear();
    useVocabularyStore.setState({ entries: {}, version: 0 });
  });
  afterEach(() => {
    paginator.remove();
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  });

  it('shows the line that follows the last one before it', async () => {
    await open('paginated');
    const original = visible();
    const lookup = await lookUp(1);
    const before = visible();
    expect(before.length).toBeLessThan(original.length);

    await paginator.next();
    lookup.closeTurnedAway();
    await afterPaint();
    expect(visible()[0]).toBe(before.at(-1)! + 1);
    // The line the reader sees is still found by its position in the book.
    const line = doc().querySelectorAll('p')[before.at(-1)!]!.firstChild!;
    const range = doc().createRange();
    range.setStart(line, 3);
    const cfi = CFI.fromRange(range);
    expect(CFI.toRange(doc(), CFI.parse(cfi)).startContainer).toBe(line);

    await paginator.prev();
    lookup.closeTurnedAway();
    await afterPaint();
    expect(visible()).toEqual(original);
    expect(doc().querySelector('[cfi-inert]')).toBeNull();
  });

  it('opens no second gap when the same word is looked up again', async () => {
    await open('paginated');
    const lookup = await lookUp(1);
    await paginator.next();
    lookup.closeTurnedAway();
    const text = doc().querySelectorAll('p')[0]!.firstChild!;
    const range = doc().createRange();
    range.setStart(text, text.nodeValue!.indexOf('Hund'));
    range.setEnd(text, text.nodeValue!.indexOf('Hund') + 4);
    overlayer.add.mockClear();
    lookup.open(range);
    await vi.waitFor(() => expect(overlayer.add).toHaveBeenCalledTimes(1));
    expect(doc().querySelectorAll('[cfi-inert]')).toHaveLength(1);
  });

  it('draws the underlines again only when what they show changes', async () => {
    await open('paginated');
    renderHook(() => useLookup('book', 0, () => {}));
    const drawn = () => doc().defaultView!.CSS.highlights.get('looked-up');
    const first = drawn();
    expect(first).toBeDefined();
    useVocabularyStore.setState({ version: useVocabularyStore.getState().version + 1 });
    expect(drawn()).toBe(first);
    useVocabularyStore.getState().recordLookup({
      word: 'Hund',
      lang: 'de',
      occurrence: { text: 'Hund', sentence: 's', translation: 'dog', forms: ['Hund'], at: 1 },
    });
    expect(drawn()).not.toBe(first);
  });
});

describe('tapping words next to each other', () => {
  const asked: string[] = [];
  beforeEach(async () => {
    asked.length = 0;
    overlayer.add.mockClear();
    useVocabularyStore.setState({ entries: {}, version: 0 });
    mock.answer = async ({ text = '', lemma }) => {
      if (lemma) return { forms: [lemma] };
      asked.push(text);
      return { translation: `<${text}>`, ...(!/\s/.test(text) && { lemma: text }) };
    };
    await open('paginated');
  });
  afterEach(() => paginator.remove());

  const tap = async (word: string, line = 1) => {
    const p = doc().querySelectorAll('p')[line - 1]!;
    const walker = doc().createTreeWalker(p, NodeFilter.SHOW_TEXT);
    const range = doc().createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.nodeValue!.indexOf(word);
      if (at < 0) continue;
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
    }
    const rect = range.getBoundingClientRect();
    const frame = doc().defaultView!.frameElement!.getBoundingClientRect();
    const handled = eventDispatcher.dispatchSync('iframe-single-click', {
      bookKey: 'book',
      windowX: frame.left + (rect.left + rect.right) / 2,
      windowY: frame.top + (rect.top + rect.bottom) / 2,
    });
    expect(handled).toBe(true);
    await afterPaint();
  };
  const saved = () =>
    Object.values(useVocabularyStore.getState().entries)
      .filter((entry) => !entry.deletedAt)
      .map((entry) => entry.word);

  it('translates them as one phrase and saves only that', async () => {
    renderHook(() => useLookup('book', 0, () => {}));
    await tap('lief');
    expect(saved()).toEqual(['lief']);
    await tap('durch');
    await tap('Hund');
    expect(asked).toEqual(['lief', 'lief durch', 'Hund lief durch']);
    expect(saved()).toEqual(['Hund lief durch']);
  });

  it('saves only the phrase when the first word is still being translated', async () => {
    const first = Promise.withResolvers<unknown>();
    const reply = mock.answer;
    mock.answer = () => first.promise;
    renderHook(() => useLookup('book', 0, () => {}));
    await tap('lief');
    mock.answer = reply;
    await tap('durch');
    first.resolve({ translation: 'ran', lemma: 'laufen' });
    await afterPaint();
    expect(saved()).toEqual(['lief durch']);
  });

  it('keeps a word that was looked up before, and whether it was known', async () => {
    const occurrence = { text: 'lief', sentence: 's', translation: 'ran', forms: ['lief'], at: 1 };
    const { recordLookup, setState } = useVocabularyStore.getState();
    recordLookup({ word: 'lief', lang: 'de', occurrence });
    setState('de:lief', 'mastered');
    renderHook(() => useLookup('book', 0, () => {}));
    await tap('lief');
    await tap('durch');
    expect(saved()).toEqual(['lief', 'lief durch']);
    expect(useVocabularyStore.getState().entries['de:lief']!.state).toBe('mastered');
  });

  it('keeps words apart that are not neighbours', async () => {
    renderHook(() => useLookup('book', 0, () => {}));
    await tap('Hund');
    await tap('durch');
    await tap('durch', 3);
    expect(asked).toEqual(['Hund', 'durch', 'durch']);
  });
});
