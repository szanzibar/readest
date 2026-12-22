import { renderHook } from '@testing-library/react';
import * as CFI from 'foliate-js/epubcfi.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { Renderer } from '@/types/view';
import { eventDispatcher } from '@/utils/event';
import { useVocabularyStore } from '@/store/vocabularyStore';

const mock = vi.hoisted(() => ({
  view: null as unknown,
  answer: async (): Promise<unknown> => ({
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
  fetchWithAuth: async () => ({ json: mock.answer }),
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
