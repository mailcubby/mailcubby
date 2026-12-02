# Security policy

Mailcubby stores email that may contain personal data, so we take security reports seriously. Thank you for helping keep its users safe.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability** ([direct link](https://github.com/mailcubby/mailcubby/security/advisories/new)). If you can't use GitHub, email [info@mailcubby.dev](mailto:info@mailcubby.dev) with "Security" in the subject.

Please include the version (`mailcubby version`), the mode (local or server), steps to reproduce, and the impact you expect. We aim to acknowledge reports within a few working days and will keep you updated until a fix is released. We are happy to credit you in the release notes if you wish.

## Supported versions

Mailcubby is in early release (0.x). Security fixes go into the latest release only, so please upgrade before reporting.

## Scope

Local mode has no authentication by design and must not be exposed to a network you don't trust; reports that only work because someone exposed a local-mode instance to such a network are out of scope. Attacks on a loopback instance from a web page or another origin (CSRF, DNS rebinding, bypassing the Host, Origin or MCP checks) are in scope, as is everything else, including server-mode authorisation, tenant isolation between projects, the sandboxed HTML preview and the SMTP server, is in scope.
