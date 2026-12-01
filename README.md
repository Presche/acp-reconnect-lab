# ACP Reconnect Lab

Check captured Agent Client Protocol v2 reconnect traces for replay-boundary and prompt-retry regressions. The CLI reads local JSONL and writes a JSON report with line numbers. It runs with Node.js 22 or later and uses no npm packages, model calls, or accounts.

ACP v2 entered Preview on November 20, 2026. Its reconnect rules include a replay marker for each announced child, a current-state snapshot before a successful resume response, and stable message IDs for retained idempotent prompts. [ACP v2 Preview](https://agentclientprotocol.com/announcements/acp-v2-preview)

## Run the lab

```sh
node src/cli.mjs check fixtures/healthy.jsonl
node src/cli.mjs check fixtures/broken.jsonl
npm test
```

Use a file path or `-` to read stdin. The fixtures are original synthetic transcripts. They simulate wire behavior without starting an editor or agent.

| Fixture | Scenario | Expected result |
| --- | --- | --- |
| [healthy](fixtures/healthy.jsonl) | Complete root and child replay, current snapshot, then retry of a known prompt | Exit `0`, replay `complete` |
| [broken](fixtures/broken.jsonl) | Retry returns a different ID during one active session, then reconnect omits the child marker | Exit `1`, `RETRY_CHANGED_MESSAGE` on line 9 and `REPLAY_MARKER_MISSING` on line 23 |
| [lost-ack](fixtures/lost-ack.jsonl) | Connection drops after insertion but before the prompt response, then a keyed retry receives a response after reconnect | Exit `0`, one unanswered prompt before disconnect |
| [truncated](fixtures/truncated.jsonl) | Connection drops during a replay | Exit `0`, replay `truncated` |

The 17 automated tests passed on Windows with Node.js 22.11.0. The upstream fixture check below is a separate integration run.

## Check a captured trace

Record both directions in arrival order, from the receiving side's perspective if possible. Start each connection with its `initialize` exchange and use one connection label per transport lifetime. Include disconnect events only when observed.

```jsonl
{"connection":"first","from":"client","message":{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":2,"capabilities":{},"info":{"name":"editor","version":"1.0.0"}}}}
{"connection":"first","from":"agent","message":{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":2,"capabilities":{"session":{}},"info":{"name":"agent","version":"1.0.0"}}}}
{"connection":"first","event":"disconnect"}
```

Analyze a trace from one logical agent at a time. Prompt retry correlation uses the session ID and key across its connections. The report includes typed diagnostics, each observed resume outcome, and prompts that still lacked a response when their transport or trace ended. It omits prompt bodies and idempotency keys. Connection labels and session IDs remain in the report.

| Exit code | Meaning |
| --- | --- |
| `0` | No checked rule failed. Review `resumes` and `unansweredPrompts` for errors, disconnects, or truncated replay. |
| `1` | A checked message or sequence violated a protocol rule. |
| `2` | Input or invocation error, unsupported trace layout, or the transcript ended during an operation without a recorded response or disconnect. |

## Checked rules

- A replaying resume requires one root marker and one marker for each child announced during that resume, at any depth. The parent and child markers may arrive in either order.
- When one resume is being replayed, the checker flags an update from a session with no active root or child announcement on that connection. It skips this attribution when a pending new session or fork may explain early updates.
- A successful resume needs a current root `state_update` before its response. With replay, the snapshot comes after the root marker. An early state update is flagged when the session was inactive on that connection.
- A resume without a cursor allows a current snapshot but does not allow a replay marker. A resume that fails after its markers completed is reported as a failed resume with complete replay.
- A keyed prompt retry must use the original prompt content and a retained accepted message ID. The analyzer checks the ID when the same session is still active on the same connection or a completed replay on the new connection contains the previously acknowledged ID. A lost acknowledgement leaves the original response unknown.

The tool accepts preview extension payloads and treats tool calls as JSON data. Its conformance scope is the lifecycle rules above. Overlapping resumes for one session are an unsupported trace layout. [Session setup](https://agentclientprotocol.com/protocol/v2/session-setup) · [Prompt lifecycle](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle)

## Upstream interoperability

The optional test starts the official ACP Test Compatibility Kit's deterministic Python fixtures over stdio and audits their replies. It checks the upstream file hashes before execution and uses a temporary session directory. The four scenarios use fixture processes and require no models or accounts. [Pinned ACP TCK checkout](https://github.com/agentclientprotocol/acp-tck/tree/7c71c4d1af0994e73bdc100c9f7f6b98f2319cda)

```sh
git clone https://github.com/agentclientprotocol/acp-tck.git .upstream-work/acp-tck
git -C .upstream-work/acp-tck checkout --detach 7c71c4d1af0994e73bdc100c9f7f6b98f2319cda
python scripts/check_upstream_fixtures.py .upstream-work/acp-tck/tests/fixtures/agents/v2
```

| Official fixture scenario | Wire frames | Observed result |
| --- | ---: | --- |
| Persisted reconnect and retry | 22 | Same acknowledged message ID across two fixture processes |
| Conforming parent and child replay | 44 | Exit `0` |
| Missing child marker | 43 | Exit `1`, `REPLAY_MARKER_MISSING` on line 43 |
| Unannounced child | 19 | Exit `1`, `UNANNOUNCED_SESSION_UPDATE` on line 15 |

The protocol comparison between beta.4 and the November 26 upstream snapshot found one schema change, the stabilization of the `speed` configuration category. The reconnect fields checked here are identical. The project's synthetic fixtures are also validated against the pinned envelope and method payload schemas. A production adapter and editor pairing remains unverified. [Beta.4 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/schema-v2.0.0-beta.4/schema/v2/schema.json) · [November 26 snapshot](https://github.com/agentclientprotocol/agent-client-protocol/blob/927e31867b31b1e3c961c7edee7e3680b90be718/schema/v2/schema.json)

[Selection evidence and comparisons](CANDIDATES.md)

## License

[MIT](LICENSE)
