# Contributing to Mailcubby

Thanks for your interest. Mailcubby is in early release (0.x); expect large changes. Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Before you start

- Read `AGENTS.md` (conventions, commands, security rules; it applies to humans too), `docs/SPEC.md` and `docs/ARCHITECTURE.md`.
- For anything beyond a small fix, open an issue first to agree on the approach. Architectural changes need an ADR in `docs/decisions/`.
- Security issues: do not open a public issue. Use GitHub private vulnerability reporting (repository Security tab, "Report a vulnerability").

## Development setup

Requirements: Go 1.27.4, Node.js 26 LTS, pnpm 12.21, a C compiler for `make test-race`, Docker (optional). Test mail can be sent with the built-in `mailcubby sendmail` (`make seed`) or `swaks`.

```sh
make tools     # pinned sqlc and golangci-lint into ./bin
make deps      # Go modules, web packages, Playwright Chromium
make dev       # Go on :8025/:1025, Vite on :5173
make seed      # send testdata/mime/*.eml to the running instance
make check     # generate check, lint, Go tests, Vitest, build-all, bundle budget; must pass before you open a pull request
make test-race # Go tests with -race (CGO_ENABLED=1), for concurrency changes
make e2e       # Playwright end-to-end tests against the built binary, for UI changes
```

## Pull requests

- One logical change per PR, with tests. Reference the requirement IDs (`FR-xxx`) and the `docs/PLAN.md` task you are completing.
- Conventional Commit messages (`feat(api): ...`, `fix(smtpd): ...`).
- Update docs (`SPEC`, `ARCHITECTURE`, `UI`, `openapi.yaml`) in the same PR when behaviour changes.
- New dependencies need a justification in the PR description and an entry in `AGENTS.md` section 3.
- AI-assisted contributions are welcome; you are responsible for reviewing and understanding every line you submit.

## Translations

UI translation catalogs live in `web/src/lib/i18n/locales/` (`en.json` is the canonical source of truth; currently supported: `en`, `pt-PT`, `pt-BR`, `es`, `fr`, `de`).

- To improve an existing language, edit its JSON file keeping all keys and `{{placeholder}}` tokens intact.
- To add a new language, copy `en.json` to `<locale>.json`, register it in `web/src/lib/i18n/index.ts` (`SUPPORTED_LOCALES`, `LOCALE_LABELS`, `matchBrowserLocale` and `importLocaleCatalog`), and add it to `web/src/lib/i18n/index.test.ts`.
- Run `make test-web` (and `make lint`) to verify that every locale matches all keys, plural pairs (`_one`/`_other`) and interpolation placeholders in `en.json`.

## License

By contributing you certify that you have the right to submit your contribution, and you grant NOOP a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, modify, sublicense and distribute it under the PolyForm Shield License 1.0.0 (see `LICENSE`) or any other terms, including commercial licenses.
