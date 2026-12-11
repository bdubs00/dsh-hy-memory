# dsh-hy-memory

Native cognitive Agent Memory for [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness), powered by [Tencent-Hunyuan/Hy-Memory](https://github.com/Tencent-Hunyuan/Hy-Memory) and local **`Qwen4-35B-A3B`** + **`embeddinggemma-2`**.

## Architecture & DSH Seams

- **Sibling `Memory` Tab (`conversation.view`, `order: 20`)**:
  - Sits directly beside **`Chat`** (`order: 0`) and **`Trajectory`** (`order: 10`) in every session header (`Chat | Trajectory | Memory`) with zero left-sidebar clutter.
  - Uses `data-conversation-composer-overlay=""` + `--dsh-composer-height` clearance so memory entries scroll cleanly above the floating composer.
- **3-Tier Memory Scoping**:
  - **Global (`global`)** — cross-project user preferences and workflow rules.
  - **Per-Workspace (`ws__<slug>__<hash8>`)** — repository conventions, architecture, and branch-aware coding lessons.
  - **Per-OpenShell-Agent (`ag__<slug>`)** — specialist skills and operational lessons for OpenShell sandboxed agents.
- **Prefix-Cache-Safe Auto-Recall (`agent/pre-step`)**:
  - Queries all active scopes for the session in one `~35ms` vector lookup before an LLM turn and appends a `<system-reminder>` `UserMessage` (`source: { kind: "hy-memory", form: "notice" }`) — preserving 100% of DeepSeek KV cache and rendering as a compact 1-line expandable notice in `Chat`.
- **Zero-Latency Background Extraction & Compaction Rescue (`session/event`)**:
  - Extracts durable memories asynchronously via `Qwen4-35B-A3B` on `turn/end` (0ms added chat latency) and rescues unextracted `shadowedSeqs` on `compaction/summary` via DSH's append-only `session.eventAt(seq)`.
- **Universal Memory Tools (`environment: "independent"`)**:
  - `memory_search`, `memory_store`, and `memory_forget` work automatically across standard sessions, Code Mode (`ptc`), subagents, Agent Teams, and OpenShell sandboxed specialist agents.
