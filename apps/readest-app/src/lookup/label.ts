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

/**
 * Draws `text` right above the rects, as foliate's overlayer calls it: again at every layout
 * change, and over the page, so the book's text never moves. Words that run on to the next page
 * get it on both.
 */
export const labelAt =
  (text: string, onClick: () => void) =>
  (rects: Rect[]): SVGElement => {
    const group = document.createElementNS(SVG, 'g');
    const pages = Map.groupBy(rects, ({ page }) => `${page?.left} ${page?.top}`);
    for (const rectsOnPage of pages.values()) group.append(boxOn(rectsOnPage, text, onClick));
    return group;
  };

const boxOn = (rects: Rect[], text: string, onClick: () => void) => {
  const first = rects[0]!;
  const last = rects[rects.length - 1]!;
  const fontSize = Math.max(12, first.height * 0.65);
  const page = first.page ?? { left: 0, top: 0, right: window.innerWidth, bottom: Infinity };
  // Most fonts' letters are about half as wide as high.
  const lines = Math.ceil((text.length * fontSize * 0.5) / (page.right - page.left));
  const above = first.top - page.top > (lines + 0.2) * LINE_HEIGHT * fontSize;
  const anchor = above ? first : last;
  // It grows towards the middle of the page, where there is room for a long translation.
  const growsRight = anchor.left + anchor.right < page.left + page.right;
  const left = lines > 1 || !growsRight ? page.left + MARGIN : anchor.left;
  const right = lines > 1 || growsRight ? page.right - MARGIN : anchor.right;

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
