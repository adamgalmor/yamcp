# yamcp

OpenAPI → secure MCP server (scoped auth, allow/deny policy, rate limiting, redacted audit log). See README.md for the request pipeline and architecture.

## Verification loop (run before reporting any change done)

```bash
npm run build   # tsc
npm run lint    # eslint src test
npx prettier --check .
npm test        # vitest run
```

This is the same gate CI runs (`.github/workflows/ci.yml`). All four must pass before a change is considered finished — don't hand back a diff you haven't run this against.

## Conventions

- Tests live in `test/*.test.ts` (vitest), fixtures in `test/fixtures`.
- Source is organized by pipeline stage: `src/spec` (OpenAPI parsing), `src/security` (auth/policy/rate-limit), `src/proxy`, `src/audit`, `src/server`, `src/config`.
- Format with `npm run format` (prettier) rather than hand-formatting.
