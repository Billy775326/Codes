# Architecture

Codes runs a React web client and one Node.js workspace service. The service adapts the installed Codex App Server, owns browser access, and journals Codes operations. Codex owns native execution and conversation history.

## Chosen route

```mermaid
flowchart LR
  Browser["Browser"] -->|"HTTP mutations and snapshots"| Service["Codes service"]
  Service -->|"SSE updates and replay"| Browser
  Service -->|"JSONL over stdio"| Codex["Codex App Server"]
  Service --> SQLite["Codes workspace metadata"]
  Codex --> History["Codex home and native history"]
  Service --> Project["Registered project files"]
  Codex --> Project
```

The service uses native structured messages for turns, reviews, permissions, approvals, questions, and history. It checks the installed protocol before opening a runtime. The browser can close or reconnect without taking ownership of the process.

## Responsibilities

| Layer             | Owns                                                                                   | Entry points                                                                                                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native adapter    | Protocol discovery, runtime epoch, JSONL I/O, acknowledgement deadlines                | [protocol](../src/codex/protocol.ts), [driver](../src/codex/driver.ts), [RPC](../src/codex/rpc.ts)                                                                                                                                                        |
| HTTP and events   | Host/Origin/session checks, feature routes, bounded bodies, snapshots and replay       | [HTTP](../src/server/http.ts), [routes](../src/server/routes), [events](../src/server/events.ts)                                                                                                                                                          |
| Execution         | Verified project context, native dispatch, terminal correlation and durable receipts   | [service](../src/server/service.ts), [store](../src/server/store.ts)                                                                                                                                                                                      |
| Interactions      | Runtime-bound approval and blocking question callbacks, durable asynchronous questions | [native interactions](../src/server/interactions/native-interactions.ts), [async questions](../src/server/interactions/async-questions.ts)                                                                                                                |
| History and files | Scheduled native reads, working-tree and document previews, bounded project writes     | [read scheduler](../src/server/conversations/conversation-reads.ts), [history](../src/server/conversations/conversation-history.ts), [file management](../src/server/project-file-management.ts), [document previews](../src/server/document-previews.ts) |
| Web client        | Drafts, responsive layout, active feed, and delivery controls                          | [workspace](../src/web/main.tsx), [timeline](../src/web/conversations/useConversationTimeline.ts), [delivery](../src/web/composer/useMessageDelivery.ts), [layout](../src/web/useWorkspaceLayout.ts)                                                      |

## Module boundaries

The [dependency test](../tests/architecture.test.ts) checks source imports, including type imports. The web client and native adapter can each depend on shared contracts. The server composes the adapter and shared contracts. Shared code has no dependencies on those three layers. The graph must remain acyclic.

- [Conversation management](../src/server/conversations/management.ts) owns rename and archive operations. Archive and queue dispatch share the [native turn check](../src/codex/turns.ts). An unknown turn status blocks both operations.
- [Dispatch](../src/server/execution/dispatch.ts) handles native sends and reviews after admission. [Recovery](../src/server/execution/recovery.ts) matches history by turn or client message ID. A history read that outlives the execution lease cannot settle a replacement task.
- [Conversation state](../src/web/conversations/useConversationState.ts) owns selection, cached views and sidebar summaries. [The feed](../src/web/conversations/useConversationFeed.ts) manages snapshot refresh, event ordering, text batching and cleanup on selection changes.
- [Preview formats](../src/shared/document-previews.ts) classify file types. [Message links](../src/web/files/links.ts) resolve paths and project ownership for the UI. The server independently enforces access for every read.

## Execution and recovery

1. The browser allocates an operation ID. Codes records the operation before native dispatch and uses that ID as `clientUserMessageId` for applicable turns.
2. An identical retry of the same ID reads the existing operation receipt. A different request with the same ID is rejected. Sends and native reviews share an execution lease per conversation.
3. Native acceptance records the turn identity. The lease clears when a matching terminal event or confirmed history result proves the outcome. Stop requests interruption and waits for terminal evidence.
4. A lost acknowledgement or dead runtime can leave the result unknown. **Check result** reconciles the original operation against recent native history. Restart preserves uncertainty and expires callbacks from the previous runtime.

During reconciliation, [the transition](../src/server/execution/transition.ts) applies the receipt, queue settlement and conversation summary in one synchronous SQLite transaction. Only after commit does the service update the live view and publish the summary, state, interactions, queue and any recovered diff. A failed transaction leaves the previous receipt available for another check.

Approvals and blocking questions are scoped to the live runtime epoch and request ID. Multiple signed-in browsers share their pending state. Asynchronous questions have their own persistent records. [Interaction behavior](conversation-workflow.md#answer-codex-questions)

## Queued messages and native branches

The persisted queue and dispatcher live in [conversation-queue.ts](../src/server/queue/conversation-queue.ts) and [message-queue.ts](../src/server/queue/message-queue.ts). Entries carry text, attachment references, task mode, and configuration evidence. Automatic dispatch verifies readiness and the applicable Codex configuration. Native acceptance removes the queue entry while the task's receipt remains. Restart or uncertainty holds waiting work.

Native fork creates a conversation through a completed turn. Branch identity and its operation receipt are separate from task execution receipts. The new conversation shares the project's current files. [Queue and fork controls](conversation-workflow.md)

## Rendering and resource limits

The browser coalesces streaming updates and renders completed messages as Markdown. Recent transcript views can appear while a fresh snapshot and SSE connection load. The cache holds transcript data. The service supplies current receipts, approval state, and execution context.

| Resource                                 | Current bound                                                        |
| ---------------------------------------- | -------------------------------------------------------------------- |
| Native JSONL frame                       | 16 MiB                                                               |
| Concurrent native history reads          | Two, including up to one background pagination read                  |
| Pending native history reads             | 24, with a five-second admission wait                                |
| Native history page                      | Up to 12 turns, 240 mapped messages, and 2 MiB of mapped text        |
| Browser historical window and live cache | Three retained pages and a separate live cache of up to 240 messages |
| Recently opened conversation cache       | Six views, up to 240 messages and 512 Ki characters per view         |
| Event replay                             | 512 events or 1 MiB                                                  |
| Pending queue entries                    | Ten per conversation and 100 per workspace                           |

The read scheduler shares identical requests and stops fetching subsequent native pages after the last reader disconnects. A recognizable oversized history response can fail its request without closing the connection. An invalid or unidentifiable frame tears down the shared connection and leaves unfinished work protected. [History loading](../src/server/conversations/conversation-history.ts) reads legacy history one turn at a time. For large local logs, a bounded tail scan checks the latest turn before requesting a full frame. Historical cursors are opaque, so Codes uses a native summary to identify the turn and checks its byte range before loading more. Paginated history reads metadata and hydrates items separately. When the frame or display budget is exceeded, Codes shrinks the page, then requests a single native summary and finally metadata only. The cursor, sort direction and deadline stay fixed throughout retries. A failed metadata read remains an explicit error.

[Rollout lookup](../src/server/conversations/rollout.ts) indexes offsets from the end in 256 KiB blocks and retains up to 2,048 turn ranges for each of eight files. A file version change invalidates its offsets. [Turn details](../src/server/conversations/turn-details.ts) use the background read slot and require a matching native thread, directory, turn, and local log header. Only the CLI supplies the file path. A page contains up to 48 visible events and 512 KiB of JSON. Text previews stop at 32 Ki characters per event. Long image records retain a bounded prefix and suffix for the saved path. The log is read-only and supplies display data only. Codex responses remain authoritative for navigation, execution state, approvals, and recovery.

Directory listings and small text previews share an estimated 2 MiB per signed-in tab, with up to eight entries of each kind and a 30-second freshness window. Codes refreshes cached reads in the background and requires current file data before attaching it. A matching Word file version lets the server skip document extraction. Images and PDF data load on demand through their existing preview paths.

The session sidebar retains one first page each for Active and Archived for 30 seconds. Search results and additional pages are fetched on demand. Codex model and mode catalogs are shared across tabs for up to 60 seconds per runtime. Account and runtime changes invalidate those catalogs. Effective execution configuration still comes directly from Codex.

A tab remembers up to 100 conversation reading anchors using a turn ID and scroll offset. An anchor on an older page can fetch that page again through its native cursor. A missing anchor falls back to the latest messages.

Other budgets are documented where they apply. [Files and previews](conversation-details.md#preview-documents-images-and-html) · [Attachments](image-attachments.md#supported-inputs-and-limits) · [Browser recovery](operations.md#when-the-page-disconnects)

## Native sessions and working directories

The session list pages native metadata without loading transcripts. Snapshots use the native thread working directory to establish file and execution context. A missing directory keeps history readable while directory actions wait for recovery. [Working directories](conversations.md#working-directories)

SQLite schema 6 stores directory scopes, preferences where applicable, receipts, queues, and attachment metadata. The native history and CLI login belong to the Codex home. [Persistent state](operations.md#persistent-state)

## Compatibility and trust

The [CI workflow](../.github/workflows/checks.yml) checks native metadata on CLI 0.166.0, 0.167.0, 0.168.0, 0.172.0, and 0.177.4. The installed runtime's generated schema determines required and optional capabilities. Missing optional behavior is surfaced in the interface. [Development checks](development.md#checks)

Codes is a single-owner service. Its HTTP access rules protect workspace entry, while native sandbox and approval rules govern execution. Project writes validate registered paths and server-side permissions. Explicit out-of-scope previews are read-only and show a warning. [Access and hosting](operations.md#network-and-access) · [Files and changes](conversation-details.md)

## Source references

- [Codex App Server](https://learn.chatgpt.com/docs/app-server)
- [Codex CLI](https://learn.chatgpt.com/docs/codex/cli)
- [Codex IDE extension](https://learn.chatgpt.com/docs/codex/ide)
