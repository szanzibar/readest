import { beforeEach, describe, expect, it } from 'vitest';
import {
  formFinder,
  knownForms,
  lookedUpForms,
  lookedUpSpots,
  savedTranslation,
  setKnown,
} from '@/lookup/words';
import { useVocabularyStore } from '@/store/vocabularyStore';

const spot = { text: 'auf', sentence: 'Er hörte endlich auf.', bookHash: 'b1' };
const forms = ['hörte … auf', 'hört … auf', 'aufgehört'];
const occurrence = { ...spot, translation: 'stopped', forms, cfi: 'epubcfi(/6/4!/4/2)', at: 1 };
const store = () => useVocabularyStore.getState();

const found = (text: string) =>
  formFinder(lookedUpForms('de'))(text).map(([start, end]) => text.slice(start, end));

describe('words translated in place', () => {
  beforeEach(() => {
    useVocabularyStore.setState({ entries: {}, version: 0 });
    store().recordLookup({ word: 'aufhören', lang: 'de', occurrence });
  });

  it('keeps a translation for its own sentence only', () => {
    expect(savedTranslation('de', spot)?.translation).toBe('stopped');
    expect(savedTranslation('de', { ...spot, sentence: 'Er stand auf.' })).toBeUndefined();
    expect(savedTranslation('de', { ...spot, bookHash: 'b2' })).toBeUndefined();
  });

  it('keeps the translation when the dictionary saves the same word in the same sentence', () => {
    const { sentence, bookHash } = spot;
    store().recordLookup({
      word: 'aufhören',
      lang: 'de',
      occurrence: { sentence, bookHash, at: 2 },
    });
    expect(savedTranslation('de', spot)?.translation).toBe('stopped');
    expect(knownForms('aufhören', 'de')).toEqual(forms);
  });

  it('finds a separable verb split and whole, but not its parts alone', () => {
    expect(found('Er hörte mit dem Rauchen auf.')).toEqual(['hörte', 'auf']);
    expect(found('Hört das nie auf?')).toEqual(['Hört', 'auf']);
    expect(found('Als es aufhörte, war es still. Es hat auf\u00adge\u00adhört.')).toEqual([
      'aufhörte',
      'auf\u00adge\u00adhört',
    ]);
    expect(found('Sie hörte Musik, auf dem Sofa. Er saß auf dem Stuhl.')).toEqual([]);
  });

  it('finds phrases whole and words only where they stand alone', () => {
    const phrase = { text: 'die Nase voll', translation: 'fed up', sentence: 's', at: 2 };
    store().recordLookup({ word: phrase.text, lang: 'de', occurrence: phrase });
    const ort = { text: 'Orte', translation: 'places', sentence: 's', forms: ['Orte'], at: 3 };
    store().recordLookup({ word: 'Ort', lang: 'de', occurrence: ort });
    expect(found('Er hatte die\nNase voll von Orten. Der Ort, die Worte.')).toEqual([
      'Ort',
      'die\nNase voll',
    ]);
  });

  it('underlines an article only where it was looked up', () => {
    const das = {
      ...spot,
      text: 'das',
      translation: 'the',
      forms: [],
      cfi: 'epubcfi(/6/4!/4/4)',
      at: 3,
    };
    store().recordLookup({ word: 'der', lang: 'de', occurrence: das });
    expect(found('Er sah das Haus, der Hund.')).toEqual([]);
    expect(lookedUpSpots('de', 'b1')).toContain(das.cfi);
  });

  it('underlines nothing of a word the reader knows', () => {
    expect(lookedUpSpots('de', 'b1')).toEqual([occurrence.cfi]);
    expect(lookedUpSpots('de', 'b2')).toEqual([]);
    setKnown('aufhören', 'de', true);
    expect(lookedUpForms('de')).toEqual([]);
    expect(lookedUpSpots('de', 'b1')).toEqual([]);
    expect(savedTranslation('de', spot)?.isKnown).toBe(true);
    setKnown('aufhören', 'de', false);
    expect(lookedUpForms('de')).toContain('hörte … auf');
  });

  it('leaves words that were only looked up in a dictionary alone', () => {
    const sentence = 'Ein Sack.';
    store().recordLookup({ word: 'Sack', lang: 'de', occurrence: { sentence, at: 3 } });
    expect(found('Ein Sack.')).toEqual([]);
  });
});
