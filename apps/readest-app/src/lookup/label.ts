import { useThemeStore } from '@/store/themeStore';

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  height: number;
  page?: { left: number; top: number; right: number; bottom: number } | null;
}

const SVG = 'http://www.w3.org/2000/svg';
const MARGIN = 8;

const LINE_HEIGHT = 1.35;

// Sized by the smallest letters, so a selection from a heading into the text gets the text's size.
const sizeOf = (text: string, letters: number, pageWidth: number) => {
  const fontSize = Math.max(12, letters * 0.65);
  // Most fonts' letters are about half as wide as high.
  const width = text.length * fontSize * 0.5;
  // A line grows from its word towards the page's middle, so it has half the page; more takes it all.
  const wide = width > pageWidth / 2 - MARGIN;
  const lines = wide ? Math.ceil(width / (pageWidth - 2 * MARGIN)) : 1;
  return { fontSize, lines, wide, height: (lines + 0.2) * LINE_HEIGHT * fontSize };
};

const WORD_START = /^[\p{L}\p{M}\p{N}\u00ad]*/u;

/**
 * Makes the first line of `range` taller by the height of its label, so the label covers no text.
 * Not where that would push the line on to the next page. Returns what closes the gap again.
 */
export const openGap = (range: Range, text: string, redraw: () => void): (() => void) => {
  const doc = range.startContainer.ownerDocument!;
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
  const before = rects[0];
  if (!before) return () => {};
  const letters = Math.min(...rects.map((rect) => rect.height));
  // The paginator sizes the root to one page.
  const { width } = doc.documentElement.getBoundingClientRect();
  const gap = doc.createElement('span');
  gap.setAttribute('cfi-inert', '');
  // Empty and inline, so it adds no text and no place to break the line.
  const height = before.height + sizeOf(text, letters, width).height;
  Object.assign(gap.style, {
    lineHeight: `${height}px`,
    verticalAlign: 'text-bottom',
  });
  const remove = () => {
    const parent = gap.parentNode;
    gap.remove();
    parent?.normalize();
  };
  // A line breaks before a word, so a gap there can stay behind on the line above. Behind the word's
  // start it can't, unless the word is hyphenated across lines.
  const { startContainer: node, startOffset } = range;
  const behind = doc.createRange();
  if (node.nodeType === Node.TEXT_NODE) {
    const word = WORD_START.exec(node.textContent!.slice(startOffset))![0];
    behind.setStart(node, startOffset + word.length);
  }
  const start = range.cloneRange();
  start.collapse(true);
  for (const at of [behind, start]) {
    if (at.startContainer === doc) continue;
    at.insertNode(gap);
    const after = [...range.getClientRects()].find((rect) => rect.width > 0);
    const line = gap.getClientRects()[0];
    // Its box is centred in its line height, which ends where the word's letters do.
    if (
      after &&
      line &&
      Math.abs(after.left - before.left) <= 1 &&
      Math.abs((line.top + line.bottom) / 2 - (after.bottom - height / 2)) < after.height / 2
    ) {
      redraw();
      return () => {
        remove();
        redraw();
      };
    }
    remove();
  }
  return () => {};
};

/**
 * Draws `text` right above the rects, as foliate's overlayer calls it: again at every layout
 * change. Words that run on to the next page get it on both.
 */
export const labelAt =
  (text: string, onClick: () => void) =>
  (rects: Rect[]): SVGElement => {
    const group = document.createElementNS(SVG, 'g');
    const drawn = rects.filter((rect) => rect.right > rect.left);
    const pages = Map.groupBy(drawn, ({ page }) => `${page?.left} ${page?.top}`);
    for (const rectsOnPage of pages.values()) group.append(boxOn(rectsOnPage, text, onClick));
    return group;
  };

const boxOn = (rects: Rect[], text: string, onClick: () => void) => {
  const first = rects[0]!;
  const last = rects[rects.length - 1]!;
  const page = first.page ?? { left: 0, top: 0, right: window.innerWidth, bottom: Infinity };
  const letters = Math.min(...rects.map((rect) => rect.height));
  const size = sizeOf(text, letters, page.right - page.left);
  const { fontSize, lines, wide } = size;
  const above = first.top - page.top >= size.height - 1;
  const anchor = above ? first : last;
  // It grows towards the middle of the page, where there is room for a long translation.
  const growsRight = anchor.left + anchor.right < page.left + page.right;
  const left = wide || !growsRight ? page.left + MARGIN : anchor.left;
  const right = wide || growsRight ? page.right - MARGIN : anchor.right;

  const box = document.createElementNS(SVG, 'foreignObject');
  const height = (lines + 2) * LINE_HEIGHT * fontSize;
  box.setAttribute('x', `${left}`);
  box.setAttribute('y', `${above ? anchor.top - height : anchor.bottom}`);
  box.setAttribute('width', `${Math.max(right - left, 0)}`);
  box.setAttribute('height', `${height}`);

  const { bg, fg } = useThemeStore.getState().themeCode;
  const frame = document.createElement('div');
  Object.assign(frame.style, {
    display: 'flex',
    height: '100%',
    alignItems: above ? 'flex-end' : 'flex-start',
    justifyContent: growsRight ? 'flex-start' : 'flex-end',
  });
  const label = document.createElement('div');
  label.className = 'lookup-label';
  label.textContent = text;
  label.onclick = (event) => {
    event.stopPropagation();
    onClick();
  };
  Object.assign(label.style, {
    boxSizing: 'border-box',
    maxWidth: '100%',
    padding: '0 0.35em',
    border: `1px solid ${fg}`,
    borderRadius: '3px',
    background: bg,
    color: fg,
    font: `${fontSize}px/${LINE_HEIGHT} sans-serif`,
    cursor: 'pointer',
    pointerEvents: 'auto',
  });
  frame.append(label);
  box.append(frame);
  return box;
};
