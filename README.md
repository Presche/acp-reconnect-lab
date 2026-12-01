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

The 14 automated tests passed on Windows with Node.js 22.11.0. All 84 fixture messages were checked against the upstream ACP v2 beta.4 envelope and method payload schemas separately from the behavioral checks. [Upstream schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/schema-v2.0.0-beta.4/schema/v2/schema.json)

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
- A successful resume needs a current root `state_update` before its response. With replay, the snapshot comes after the root marker. An early state update is flagged when the session was inactive on that connection.
- A resume without a cursor allows a current snapshot but does not allow a replay marker. A resume that fails after its markers completed is reported as a failed resume with complete replay.
- A keyed prompt retry must use the original prompt content and a retained accepted message ID. The analyzer checks the ID when the same session is still active on the same connection or a completed replay on the new connection contains the previously acknowledged ID. A lost acknowledgement leaves the original response unknown.

The tool accepts preview extension payloads and treats tool calls as JSON data. Its conformance scope is the lifecycle rules above. Overlapping resumes for one session are an unsupported trace layout. [Session setup](https://agentclientprotocol.com/protocol/v2/session-setup) · [Prompt lifecycle](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle)

[Selection evidence and comparisons](CANDIDATES.md)

## License

[MIT](LICENSE)
