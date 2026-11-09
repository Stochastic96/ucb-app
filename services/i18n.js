import en from '../constants/translations/en';

// The app ships in English only. The EN/DE toggle and constants/translations/de.js
// were removed on 2026-11-09: the German table had drifted out of sync with the
// English one, and a half-translated UI reads worse than a consistent English one.
//
// This is NOT about the legal screens: Impressum and Datenschutzerklärung are German
// by law (§ 5 DDG, Art. 13 DSGVO) and stay German, as German-language screens rather
// than translations of the English ones.
//
// t() is kept as the single lookup point so the string table stays out of the
// components, and so a second language can be reintroduced by adding a table here
// rather than by touching every screen.

export function t(key, params) {
  let str = en[key] ?? key;
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      str = str.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v ?? ''));
    });
  }
  return str;
}

// Hook form, so components do not import the bare function.
export function useTranslation() {
  return t;
}
