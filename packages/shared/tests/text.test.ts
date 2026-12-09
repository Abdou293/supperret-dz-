import { describe, expect, it } from 'vitest';
import { cleanText, hasArabic, matchesSearch, normalizeSearch, searchTokens, stripArabicArticle, truncate } from '../src/text.js';

describe('normalizeSearch', () => {
  it('strips Arabic diacritics', () => {
    expect(normalizeSearch('حَلِيب')).toBe('حليب');
    expect(normalizeSearch('سُكَّر')).toBe('سكر');
  });

  it('unifies alef, ya and ta-marbuta spellings', () => {
    expect(normalizeSearch('أرز')).toBe(normalizeSearch('ارز'));
    expect(normalizeSearch('إفطار')).toBe(normalizeSearch('افطار'));
    expect(normalizeSearch('قهوة')).toBe(normalizeSearch('قهوه'));
    expect(normalizeSearch('مصطفى')).toBe(normalizeSearch('مصطفي'));
  });

  it('removes tatweel', () => {
    expect(normalizeSearch('حـــليب')).toBe('حليب');
  });

  it('folds Latin accents and case', () => {
    expect(normalizeSearch('Café Rapide')).toBe('cafe rapide');
    expect(normalizeSearch('CRÈME')).toBe('creme');
  });

  it('converts Arabic-Indic digits', () => {
    expect(normalizeSearch('حليب ١ لتر')).toBe('حليب 1 لتر');
  });

  it('collapses punctuation and whitespace', () => {
    expect(normalizeSearch('  Lait   1/2 - L  ')).toBe('lait 1 2 l');
  });

  it('is stable (idempotent)', () => {
    const once = normalizeSearch('حَلِيب كانديا 1L');
    expect(normalizeSearch(once)).toBe(once);
  });

  it('handles empty input', () => {
    expect(normalizeSearch('')).toBe('');
  });
});

describe('searchTokens / matchesSearch', () => {
  it('splits a query into tokens', () => {
    expect(searchTokens('حليب كانديا')).toEqual(['حليب', 'كانديا']);
    expect(searchTokens('   ')).toEqual([]);
  });

  it('matches every token as a prefix, in any order', () => {
    expect(matchesSearch('حليب كانديا 1 لتر', 'كانديا حليب')).toBe(true);
    expect(matchesSearch('حليب كانديا 1 لتر', 'حلي')).toBe(true);
    expect(matchesSearch('حليب كانديا 1 لتر', 'زبدة')).toBe(false);
  });

  it('ignores diacritics on both sides', () => {
    expect(matchesSearch('حَلِيب كَانديا', 'حليب')).toBe(true);
  });

  it('matches an empty query', () => {
    expect(matchesSearch('anything', '')).toBe(true);
  });
});

describe('misc helpers', () => {
  it('detects Arabic letters', () => {
    expect(hasArabic('حليب')).toBe(true);
    expect(hasArabic('lait')).toBe(false);
  });

  it('cleans text', () => {
    expect(cleanText('  a   b ')).toBe('a b');
    expect(cleanText('   ')).toBeNull();
    expect(cleanText(null)).toBeNull();
  });

  it('truncates on grapheme boundaries', () => {
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 4)).toBe('abc');
  });
});


describe('stripArabicArticle', () => {
  it('removes ال and glued prepositions', () => {
    expect(stripArabicArticle('السكر')).toBe('سكر');
    expect(stripArabicArticle('بالحليب')).toBe('حليب');
    expect(stripArabicArticle('والزيت')).toBe('زيت');
    expect(stripArabicArticle('للاطفال')).toBe('اطفال');
  });

  it('leaves bare words, short remainders and non-Arabic alone', () => {
    expect(stripArabicArticle('سكر')).toBe('سكر');
    expect(stripArabicArticle('ال')).toBe('ال');
    expect(stripArabicArticle('الم')).toBe('الم'); // would leave a single letter
    expect(stripArabicArticle('alpha')).toBe('alpha');
    expect(stripArabicArticle('لبن')).toBe('لبن'); // starts with ل but no article
  });
});
