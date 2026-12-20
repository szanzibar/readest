import { beforeEach, describe, expect, it } from 'vitest';
import { useVocabularyStore } from '@/store/vocabularyStore';
import {
  isLookedUp,
  lookedUpForms,
  markKnown,
  markUnknown,
  savedTranslation,
} from '@/lookup/words';

const spot = { text: 'warf', sentence: 'Magnet warf den Sack zu.', bookHash: 'b1' };
const occurrence = { ...spot, translation: 'slammed shut', forms: ['zugeworfen', 'wirft'], at: 1 };
const store = () => useVocabularyStore.getState();

describe('words translated in place', () => {
  beforeEach(() => {
    useVocabularyStore.setState({ entries: {}, version: 0 });
    store().recordLookup({ word: 'zuwerfen', lang: 'de', occurrence });
  });

  it('keeps a translation for its own sentence only', () => {
    expect(savedTranslation('de', spot)?.occurrence.translation).toBe('slammed shut');
    expect(savedTranslation('de', { ...spot, sentence: 'Er warf den Ball.' })).toBeUndefined();
    expect(savedTranslation('de', { ...spot, bookHash: 'b2' })).toBeUndefined();
  });

  it('keeps the translation when the dictionary saves the same word in the same sentence', () => {
    const { sentence, bookHash } = spot;
    store().recordLookup({
      word: 'zuwerfen',
      lang: 'de',
      occurrence: { sentence, bookHash, at: 2 },
    });
    expect(savedTranslation('de', spot)?.occurrence.translation).toBe('slammed shut');
  });

  it('underlines every form until the reader knows the word', () => {
    expect(lookedUpForms('de')).toEqual(expect.arrayContaining(['zuwerfen', 'warf', 'Wirft']));
    expect(lookedUpForms('fr')).toEqual([]);
    markKnown('Wirft', 'de');
    expect(lookedUpForms('de')).toEqual([]);
    expect(isLookedUp('warf', 'de')).toBe(false);
    markUnknown('zuwerfen', 'de');
    expect(isLookedUp('warf', 'de')).toBe(true);
  });

  it('leaves words that were only looked up in a dictionary alone', () => {
    store().recordLookup({
      word: 'Sack',
      lang: 'de',
      occurrence: { sentence: 'Ein Sack.', at: 3 },
    });
    expect(isLookedUp('Sack', 'de')).toBe(false);
  });
});
