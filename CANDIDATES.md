# Why ACP Reconnect Lab

Research snapshot from December 1, 2026.

The ACP maintainers promoted v2 to Preview on November 20. The release adds per-session replay boundaries, keyed prompt retries, and rules for background and child-session state. Codex ACP 2.12.0 added session cursors and in-place rewind on November 24. A November 29 ACP registry report showed 41 successful handshakes across 42 probes. That measures ecosystem activity. [ACP Preview](https://agentclientprotocol.com/announcements/acp-v2-preview) · [Codex ACP changelog](https://github.com/agentclientprotocol/codex-acp/blob/main/CHANGELOG.md) · [Registry probe](https://github.com/agentclientprotocol/registry/blob/main/.protocol-matrix/latest.md)

| Repository | Relationship | Total stars | 7 / 30 day gains | Created | Last default-branch commit (UTC) |
| --- | --- | ---: | --- | --- | --- |
| [kunchenguid/acp-mock](https://github.com/kunchenguid/acp-mock) | Direct peer for deterministic ACP client testing | 7 | Unknown / unknown | May 2026, about 7 months | [Sep 22, 2026](https://github.com/kunchenguid/acp-mock/commit/ef9d6dc922c05ca247c10d00adb37908ef0025f5) |
| [agentclientprotocol/acp-tck](https://github.com/agentclientprotocol/acp-tck) | Direct peer for ACP replay conformance | 8 | Unknown / unknown | Sep 2026, about 3 months | [Nov 19, 2026](https://github.com/agentclientprotocol/acp-tck/commit/7c71c4d1af0994e73bdc100c9f7f6b98f2319cda) |
| [venikman/ACP-inspector](https://github.com/venikman/ACP-inspector) | Direct peer for traffic validation and replay | 10 | Unknown / unknown | Q4 2025, about 1 year | [Nov 14, 2026](https://github.com/venikman/ACP-inspector/commit/4bc54843006fce66501b8eca073c28da22d647f9) |
| [ky2renzzz/acp-core](https://github.com/ky2renzzz/acp-core) | Adjacent record/replay engine with trace matching | 4 | Unknown / unknown | Jun 2026, about 6 months | [Jun 10, 2026](https://github.com/ky2renzzz/acp-core/commit/173cc7cadb6659354ccaafcfe6b08d3c94aee096) |
| [agentclientprotocol/codex-acp](https://github.com/agentclientprotocol/codex-acp) | Adjacent editor adapter with v2 implementations | 606 | Unknown / unknown | Q4 2025, about 1 year | [Nov 30, 2026](https://github.com/agentclientprotocol/codex-acp/commit/9b985509b6317a51ba77a19ef23561b7cfa746c2) |

Star totals are GitHub page snapshots retrieved December 1, 2026 and serve as the comparison baseline. Creation windows come from GitHub repository search filters. Maintenance dates come from GitHub commit history. Comparable historical stars were unavailable for these repositories. The larger adapter's reach measures a different user need.

## Scope

- **acp-mock** already runs repeatable editor tests and replays normalized events. Its documented `agent_message_chunk` surface and SDK dependency target the earlier API. The comparison focused on whether it ships v2 reconnect and retry scenarios. [README](https://github.com/kunchenguid/acp-mock/blob/main/README.md) · [Manifest](https://github.com/kunchenguid/acp-mock/blob/main/package.json)
- **acp-tck** includes opt-in v2 checks for resume, plus deterministic positive and defective agents for its own tests. It starts an agent and drives the protocol. ACP Reconnect Lab checks a bidirectional capture exported from a specific editor-agent pairing, including per-session markers and keyed prompt identity across connections. [TCK](https://github.com/agentclientprotocol/acp-tck)
- **ACP Inspector** already provides a validation and recording toolkit. **acp-core** replays recorded wire streams and compares actual requests against the recording. This lab has a smaller focus on targeted v2 cross-connection diagnostics that can run in CI against exported files. The surveyed documentation did not show the same combination of v2 marker, snapshot and keyed-prompt checks. [ACP Inspector](https://github.com/venikman/ACP-inspector) · [acp-core](https://github.com/ky2renzzz/acp-core)

The public preview and adapter releases establish timing. The total stars of the closest three tools are 7, 8 and 10. That supports a focused initial release, while demand for a standalone trace auditor remains unverified.
