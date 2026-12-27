import { beforeEach, describe, expect, it } from 'vitest';
import {
  formFinder,
  knownForms,
  lookedUpForms,
  lookedUpSpots,
  markKnown,
  savedTranslation,
  setKnown,
  underline,
} from '@/lookup/words';
import { useVocabularyStore } from '@/store/vocabularyStore';

const spot = { text: 'auf', sentence: 'Er hörte endlich auf.', bookHash: 'b1' };
const forms = ['hörte … auf', 'hört … auf', 'aufgehört'];
const occurrence = { ...spot, translation: 'stopped', forms, cfi: 'epubcfi(/6/4!/4/2)', at: 1 };
const store = () => useVocabularyStore.getState();

const found = (text: string) =>
  formFinder(lookedUpForms('de'))(text).map(([start, end]) => text.slice(start, end));

const underlined = () =>
  [...(window.CSS.highlights.get('looked-up') ?? [])].map((range) => range.toString());

const underlineBody = (html: string, forms = lookedUpForms('de')) => {
  document.body.innerHTML = html;
  underline(document, formFinder(forms), []);
  return underlined();
};

describe('words translated in place', () => {
  beforeEach(() => {
    Object.assign(window, {
      CSS: { highlights: new Map() },
      Highlight: class extends Set<Range> {
        constructor(...ranges: Range[]) {
          super(ranges);
        }
      },
    });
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

  it('clears the underline of a known word that was filed under two entries', () => {
    const at = { sentence: 's', translation: 'a', at: 3 };
    const eine = { ...at, text: 'eine', forms: ['eine', 'einer', 'einen'] };
    store().recordLookup({ word: 'eine', lang: 'de', occurrence: eine });
    store().recordLookup({
      word: 'ein',
      lang: 'de',
      occurrence: { ...at, text: 'einer', forms: [] },
    });
    markKnown('ein', 'de', 'einer');
    expect(found('Einer sah eine Frau und einen Hund.')).toEqual([]);
    expect(found('Er hörte auf.')).toEqual(['hörte', 'auf']);
  });

  it('keeps a verb underlined when a separable verb made from it is known', () => {
    const hören = { text: 'hört', translation: 'hears', sentence: 's', forms: ['hörte'], at: 3 };
    store().recordLookup({ word: 'hören', lang: 'de', occurrence: hören });
    markKnown('aufhören', 'de', 'hörte');
    expect(found('Er hörte auf.')).toEqual(['hörte']);
  });

  it('leaves words that were only looked up in a dictionary alone', () => {
    const sentence = 'Ein Sack.';
    store().recordLookup({ word: 'Sack', lang: 'de', occurrence: { sentence, at: 3 } });
    expect(found('Ein Sack.')).toEqual([]);
  });

  describe('with a phrase and a separable verb looked up', () => {
    beforeEach(() => {
      const phrase = { text: 'die Nase voll', translation: 'fed up', sentence: 's', at: 2 };
      store().recordLookup({ word: phrase.text, lang: 'de', occurrence: phrase });
    });

    it('finds a phrase through soft hyphens', () => {
      expect(found('Er hatte die Na\u00adse voll.')).toEqual(['die Na\u00adse voll']);
    });

    it('underlines a phrase and a verb that markup splits', () => {
      expect(underlineBody('<p>Er hatte die <em>Nase</em> voll.</p>')).toEqual(['die Nase voll']);
      expect(underlineBody('<p>Er <i>hörte</i> mit <b>dem</b> Rauchen <em>au</em>f.</p>')).toEqual([
        'hörte',
        'auf',
      ]);
    });

    it('matches within a block and skips inert content', () => {
      expect(underlineBody('<p>die</p><p>Nase voll</p>')).toEqual([]);
      expect(underlineBody('<p>die<br>Nase voll</p>')).toEqual([]);
      expect(underlineBody('<div><p>die</p>Nase voll</div>')).toEqual([]);
      expect(underlineBody('<p>die Nase <span cfi-inert>voll</span></p>')).toEqual([]);
      expect(underlineBody('<p>die<span cfi-inert> gap</span> Nase voll</p>')).toHaveLength(1);
    });

    it('keeps its underline while a gap opens and closes inside it', () => {
      underlineBody('<p>Er hatte die Nase voll.</p>');
      const text = document.querySelector('p')!.firstChild!;
      const gap = document.createElement('span');
      gap.setAttribute('cfi-inert', '');
      const at = document.createRange();
      at.setStart(text, 'Er hatte die '.length);
      at.insertNode(gap);
      expect(underlined()).toEqual(['die Nase voll']);
      gap.remove();
      document.querySelector('p')!.normalize();
      expect(underlined()).toEqual(['die Nase voll']);
    });
  });
});
