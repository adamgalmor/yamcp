# Security Model

yamcp sits between an AI agent and a real API. The agent is treated as an
**untrusted caller**: capable of mistakes, prompt-injected instructions, and
adversarial inputs. The design goal is that nothing the model says can widen
its own access.

## Threat model

| Threat                                 | Mitigation                                                                                                                                                                                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model exfiltrates upstream credentials | Credentials exist only as environment variables, resolved server-side at request time. They never appear in config files, tool schemas, tool results, or logs. `Authorization` header parameters are stripped from generated tool schemas, so the model cannot even supply one. |
| Model calls an operation it shouldn't  | Policy (allow/deny globs, `readOnly`) is enforced server-side on every call — and denied tools are **not listed** to the client, so they aren't discoverable. In HTTP mode, per-token scopes narrow the set further.                                                            |
| Model floods the upstream API          | Token-bucket rate limiting, global and per-tool. Exceeding a limit returns a tool error the model can react to; the upstream never sees the traffic.                                                                                                                            |
| Malformed / adversarial arguments      | Every argument set is validated against the operation's JSON Schema (compiled with ajv) before a request is built. Path parameters are URI-encoded; unexpected properties are rejected (`additionalProperties: false`).                                                         |
| Unauthenticated remote access          | `--http` refuses to start without configured bearer tokens. Tokens are compared in constant time (SHA-256 digests + `timingSafeEqual`), so neither length nor content leaks via timing.                                                                                         |
| Secrets leaking into logs              | Audit entries pass through a recursive redactor before serialization. Built-in defaults (`password`, `token`, `secret`, `api_key`, `authorization`, `cookie`, ...) always apply, merged with per-config `redactFields`. Request/response headers are never logged at all.       |
| Repudiation ("what did the agent do?") | Every call — allowed, denied, rate-limited, invalid, or failed — writes one append-only JSONL audit line with timestamp, caller identity, decision, redacted args, upstream status, and latency.                                                                                |

## Design decisions

- **Deny-by-invisibility.** A tool removed by policy or scope is absent from
  `tools/list`, not merely blocked on call. Agents plan from the tool list;
  the safest tool is one the model never knows about.
- **Stateless HTTP mode.** Each HTTP request is authenticated independently and
  served by a short-lived server instance scoped to that caller. There is no
  session state that could bleed between callers.
- **Secure defaults.** HTTP without auth refuses to start; default redaction
  fields always apply; `audit.destination: "stdout"` is rejected in stdio mode
  (it would corrupt the protocol stream, silently disabling the server).
- **Fail loudly on missing secrets.** A referenced environment variable that is
  unset aborts startup (HTTP tokens) or fails the call (upstream credentials)
  with the variable's name — never a silent empty credential.

## What yamcp does not do

- It does not sanitize upstream **response** content. Treat API responses shown
  to a model as untrusted input in your own prompt design.
- It does not provide TLS termination; run `--http` behind a reverse proxy for
  transport encryption.
- Rate limits are per-process and reset on restart.

## Reporting

Found a vulnerability? Open a GitHub security advisory or email the maintainer.
Please do not open public issues for security reports.
