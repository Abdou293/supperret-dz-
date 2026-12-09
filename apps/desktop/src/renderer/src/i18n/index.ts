import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { directionOf, type Language } from '@grocerypos/shared';
import ar from './locales/ar.json';
import fr from './locales/fr.json';

/**
 * i18n, Arabic first.
 *
 * Arabic is the DEFAULT and the fallback — this is a product for Algerian
 * grocers, not an English app with a translation bolted on. French is the
 * second language; switching is instant and flips the whole layout to LTR.
 */

export const resources = {
  ar: { translation: ar },
  fr: { translation: fr },
} as const;

export const FALLBACK_LANGUAGE: Language = 'ar';

export async function setupI18n(language: Language = FALLBACK_LANGUAGE): Promise<typeof i18next> {
  if (!i18next.isInitialized) {
    await i18next.use(initReactI18next).init({
      resources,
      lng: language,
      fallbackLng: FALLBACK_LANGUAGE,
      supportedLngs: ['ar', 'fr'],
      interpolation: { escapeValue: false },
      returnNull: false,
      // A missing key shows the key itself in development so it is obvious,
      // and the Arabic fallback in production so a shopkeeper never sees it.
      parseMissingKeyHandler: (key) => (import.meta.env.DEV ? `⟦${key}⟧` : key.split('.').pop() ?? key),
    });
  } else if (i18next.language !== language) {
    await i18next.changeLanguage(language);
  }
  applyDocumentLanguage(language);
  return i18next;
}

/**
 * Sets `lang` and `dir` on `<html>`.
 *
 * Direction lives on the document, not in component props: that way every
 * CSS logical property (`margin-inline-start`, `inset-inline-end`) flips for
 * free, and no component needs to know which language is active.
 */
export function applyDocumentLanguage(language: Language): void {
  const html = document.documentElement;
  html.setAttribute('lang', language);
  html.setAttribute('dir', directionOf(language));
}

export async function changeLanguage(language: Language): Promise<void> {
  await i18next.changeLanguage(language);
  applyDocumentLanguage(language);
}

export default i18next;
