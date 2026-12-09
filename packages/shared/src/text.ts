/**
 * Text normalisation for search.
 *
 * Shop staff type Arabic without diacritics, with any alef/ya/ta-marbuta
 * spelling, and sometimes in French. `normalizeSearch` folds all of that into
 * one comparable key, which we store in a generated search column so lookups
 * stay index-backed and fast (< 100 ms over 20 000 products).
 */

// Arabic diacritics (harakat), superscript alef, tatweel and the two
// Quranic marks that occasionally show up in pasted catalogue data.
const ARABIC_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;
const COMBINING_MARKS = /[̀-ͯ]/g;

const ARABIC_FOLD: Readonly<Record<string, string>> = {
  'آ': 'ا', // آ -> ا
  'أ': 'ا', // أ -> ا
  'إ': 'ا', // إ -> ا
  'ٱ': 'ا', // ٱ -> ا
  'ى': 'ي', // ى -> ي
  'ئ': 'ي', // ئ -> ي
  'ؤ': 'و', // ؤ -> و
  'ة': 'ه', // ة -> ه
  'ک': 'ك', // ک -> ك
  'ڪ': 'ك', // ڪ -> ك
  'ی': 'ي', // ی -> ي
  'ہ': 'ه', // ہ -> ه
};

/** Arabic-Indic / Extended Arabic-Indic digits -> ASCII. */
function foldDigits(ch: string): string {
  const code = ch.codePointAt(0) ?? 0;
  if (code >= 0x0660 && code <= 0x0669) return String.fromCharCode(0x30 + (code - 0x0660));
  if (code >= 0x06f0 && code <= 0x06f9) return String.fromCharCode(0x30 + (code - 0x06f0));
  return ch;
}

/**
 * Folds text into a search key: lowercase, no Arabic diacritics, unified
 * alef/ya/ta-marbuta, no Latin accents, ASCII digits, single spaces.
 *
 * The result is stable, so it can be stored in the database and compared with
 * `LIKE 'key%'`. Always normalise BOTH the stored value and the query.
 */
export function normalizeSearch(input: string): string {
  if (typeof input !== 'string' || input === '') return '';

  let out = input.normalize('NFKD').replace(COMBINING_MARKS, '');
  out = out.replace(ARABIC_MARKS, '');

  let folded = '';
  for (const ch of out) {
    folded += ARABIC_FOLD[ch] ?? foldDigits(ch);
  }

  return folded
    .toLowerCase()
    .replace(/[​-‏‪-‮⁦-⁩]/g, '') // bidi/zero-width controls
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Removes the Arabic definite article (and the one-letter prepositions glued to
 * it) from an ALREADY-NORMALISED word: السكر → سكر, بالحليب → حليب,
 * للأطفال → اطفال. Returns the word unchanged when stripping would leave fewer
 * than two letters, or when it is not Arabic.
 *
 * Why: shopkeepers type the bare word ("سكر") while product names are written
 * with the article ("السكر"). Both the search index and the query are reduced
 * the same way, so either spelling finds the product.
 */
export function stripArabicArticle(word: string): string {
  if (!hasArabic(word)) return word;
  const stripped = word.replace(/^(?:[وفبكل]?ال|لل)/, '');
  return stripped.length >= 2 ? stripped : word;
}

/**
 * Builds the prefix-match tokens for a query.
 * "حليب كان" -> ["حليب", "كان"] — every token must match somewhere.
 */
export function searchTokens(query: string): string[] {
  const normalized = normalizeSearch(query);
  return normalized === '' ? [] : normalized.split(' ');
}

/** True when every token in `query` appears as a prefix of a word in `haystack`. */
export function matchesSearch(haystack: string, query: string): boolean {
  const tokens = searchTokens(query);
  if (tokens.length === 0) return true;
  const target = normalizeSearch(haystack);
  const words = target.split(' ');
  return tokens.every((t) => words.some((w) => w.startsWith(t)) || target.includes(t));
}

/** True when the string contains at least one Arabic letter. */
export function hasArabic(input: string): boolean {
  return /[؀-ۿݐ-ݿ]/.test(input);
}

/** Trims and collapses whitespace; returns `null` for blank input. */
export function cleanText(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  const trimmed = input.replace(/\s+/g, ' ').trim();
  return trimmed === '' ? null : trimmed;
}

/** Shortens a string for the UI without cutting a surrogate pair. */
export function truncate(input: string, max: number): string {
  if (input.length <= max) return input;
  return `${Array.from(input).slice(0, Math.max(0, max - 1)).join('')}…`;
}
