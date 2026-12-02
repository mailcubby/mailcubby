# ADR 0012: Web UI localisation without an i18n library

- Status: Accepted
- Date: 2026-12-02

## Context

Mailcubby's users include agencies and their clients, many of whom do not work in English. The web UI needs to be available in several languages (FR-126) without growing the image or the initial JS bundle (250 KB gzip budget), and without adding a dependency (AGENTS.md section 6: adding a dependency is a stop condition).

Libraries such as i18next or FormatJS solve translation, plural rules and formatting, but the browser already provides `Intl.PluralRules`, `Intl.NumberFormat`, `Intl.DateTimeFormat` and `Intl.RelativeTimeFormat`. What remains is a key lookup, `{{name}}` interpolation and lazy loading of catalogs.

The active language is also needed outside React: `lib/format.ts`, `lib/api.ts`, `lib/clipboard.ts` and `lib/pendingDeletes.ts` build user-visible strings from plain functions. AGENTS.md section 6 says persisted UI preferences go through `usePersistentState` and that the app has no global stores, but a hook cannot serve those non-React callers.

## Decision

1. **No i18n dependency.** `web/src/lib/i18n/index.ts` implements key lookup with English fallback, `{{name}}` interpolation, `_one`/`_other` plural keys selected with `Intl.PluralRules`, and lazy `import()` of non-English catalogs. Catalogs are flat JSON files in `web/src/lib/i18n/locales/`; `TranslationKey` is derived from `en.json`, so an unknown key is a type error and a unit test checks key and placeholder parity for every locale.
2. **Locale store exception.** The locale is held in one module-level store exposed to React through `useSyncExternalStore` (`useI18n()`) and to plain modules through `t()`, `tp()` and `getLocale()`. It persists the preference itself under `mailcubby:locale` in localStorage instead of `usePersistentState`, following the same pattern as `lib/theme.ts`. This is the only exception to "no global stores"; it holds a UI preference, never server state, which stays in TanStack Query.
3. **`<html lang>` follows the rendered language**: the selected locale once its catalog is loaded, `en` before that or if loading fails (FR-126).
4. **Sentences stay whole where practical.** Translated strings are rendered only as React text, never as HTML (AGENTS.md section 8.1). Where a sentence wraps a link or code element, the catalog may split it into fragments; this is accepted for now.

## Consequences

- Zero new dependencies; non-English catalogs are separate chunks and the initial bundle grows only by `en.json` and the small runtime.
- Adding a language means adding a catalog, a `SUPPORTED_LOCALES` entry, a label and an `importLocaleCatalog` case; the parity test fails until every key is translated.
- Advanced ICU features (select, nested plurals, rich-text interpolation) are not available. If they become necessary, adopting a library needs a new ADR.
- Split sentence fragments limit word order for translators; a future helper that interpolates React nodes into a single template can remove them without changing this decision.
