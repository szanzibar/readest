import { describe, expect, it } from 'vitest';
import { labelAt } from '@/lookup/label';

const page = { left: 0, top: 0, right: 1000, bottom: 1000 };

describe('label above a word', () => {
  it('is as wide as its text needs on one line', () => {
    // 100 letters of 13px text are about 650px wide, more than the room right of this word.
    const word = { left: 400, right: 480, top: 300, bottom: 320, height: 20, page };
    const box = labelAt('x'.repeat(100), () => {})([word]).firstElementChild!;
    const lines = Number(box.getAttribute('height')) / (1.35 * 13) - 2;
    expect(lines).toBe(1);
    expect(Number(box.getAttribute('width'))).toBeGreaterThanOrEqual(650);
  });
});
