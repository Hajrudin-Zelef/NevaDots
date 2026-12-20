# Contributing to NevaDots

NevaDots is a self-hosted French fork of OpenDots (React 19 + Hono + SQLite, durable SSE runtime). Focus changes on Spaces, Specialist Dots, text and calls, follow-up questions, corpus RAG, accounts, dot computers, and inspectable background work. Keep the documented integrations functional and report missing configuration clearly.

For bugs, include the app mode, Node version, steps to reproduce, expected behavior, and actual behavior. Remove credentials and private page content from logs or screenshots.

For features, describe the user workflow before proposing an implementation. Clearly separate functioning integrations from sample fixtures and planned work. Do not add controls that appear to connect a service when no adapter exists.

Before opening a pull request:

- Add regression coverage for changes to durable jobs, permissions, cancellation, follow-up/RAG persistence, or API behavior.
- Run the repository's full pipeline: `npm run check-format && npm run lint && npm run typecheck && npm test && npm run build`.
- Exercise changed UI behavior and check narrow-screen layouts and keyboard access.
- Update setup instructions and documentation if configuration or dependencies change. User-facing strings are in French; `src/client/responsive.css` must not be edited (add rules at the end of `refonte.css`; desktop rules under `@media (min-width: 761px)`).
- `src/shared/` is the client/server contract: any type or zod change must be checked on both sides and tested.
- Keep credentials, local databases, generated test reports, private avatars (`public/dots/leo/**`), and internal planning notes out of commits.

Project code is MIT licensed. Preserve applicable notices for any third-party code or assets you contribute.
