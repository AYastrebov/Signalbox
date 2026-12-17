# Spec 34 — MCP by code

**Status:** built, released in 0.4.3 (tracking issue [#179](https://github.com/AYastrebov/signalbox/issues/179)) · **Priority:** P2 · **Difficulty:** M · **Depends on:** [30](30-panel-api.md) (shipped). Replaces the tool list of 30's "MCP" section; its tokens, switch, transport and rules about secrets, revisions and audit stand.

The model is Cloudflare's Code Mode: [the idea](https://blog.cloudflare.com/code-mode/), [the same for an MCP server](https://blog.cloudflare.com/code-mode-mcp/), [the docs](https://developers.cloudflare.com/agents/tools/codemode/). Models write code against a typed API better than they chain tool calls, and what a call returns needn't pass through the model to reach the next one.

## Goal

An agent manages the hub by sending JavaScript. Two tools cost a fixed, small part of its context however many methods the hub has, one run does what took a call per step, and the agent can look up the shape of any entry shoes takes, which MCP didn't offer before.

## Non-goals

- New methods. The 24 that were tools are the 24 the code calls. Adding one is now cheap (one line in a description), and is for the spec that needs it.
- Cloudflare's durable runs: pausing for an approval, replay, rollback, saved snippets. Clients ask before a tool runs, and revisions undo.
- TypeScript in, or modules. Plain JavaScript.

## Anti-goals

- **Code that can reach anything but the hub's methods.** No network, files, environment or modules, and no credential in its process.
- **A crash, loop or leak that reaches the hub.** The hub is shoes' parent: if it dies, so does the proxy.
- **A weaker rule than 30's.** Masking, scopes, `expected_revision`, audit names: the code goes through the same methods.
- **Code or arguments in a log.** Code that adds a listener holds its password.

## What was measured

| | 24 tools (before) | This |
|---|---|---|
| `tools/list`, admin token | 27,583 bytes, about 7,000 tokens | 3,948 bytes, about 1,000 |
| The same with the server's instructions | 28,816 bytes | 5,934 bytes |
| Adding two listeners and listing them | 4 calls, each through the model | 1 |
| shoes' config schema (100 KB) | not reachable | searched in code |

A run of three calls against a real hub and shoes took 16 ms, of which the sandbox's process is about 1 ms (arm64 Linux, musl, release build). Code adds QuickJS to the binary and no other native dependency; it builds with the C compiler SQLite already needs.

## Tools

| Tool | Hints | Who | |
|---|---|---|---|
| `read` | read-only | any token | Runs code that can call the methods that change nothing |
| `execute` | destructive, open world | admin token | Runs code that can call every method |

Both take `{ code }`, an async arrow function (a function body, or code in a Markdown fence, also works), and answer one text block of JSON:

- `result`: what the code returned. Over 24,000 characters (about 6,000 tokens, Cloudflare's limit), `result_cut` has the start and `note` says to return less.
- `error`: `message`, the `line`, and the `details` of a refused change. The tool result is then an error.
- `logs`: what `console.log` got, up to 8,000 characters.
- `changes`: every change the code asked for, in order, with its outcome and revision. It's there when the code fails after some of them, too, because those stay.

**Why two, and not Cloudflare's `search` and `execute`.** MCP clients allow or ask per tool. With one tool for all code, letting an agent look at the status without asking would let it delete listeners without asking. The hub enforces the split: `hub.delete_entry` in `read` throws, whatever the token. `search` isn't a tool of its own, since looking things up is reading.

The descriptions list each tool's methods with their arguments, so a plain question needs no lookup. What the arguments mean and what comes back is in `spec`.

## What the code sees

- `hub.<method>(args)`: a promise of the method's result. A refusal throws an `Error`. So does a change that shoes refuses (`rejected`, `check_failed`, `failed_restored`), with the full outcome in `details`: code that ignores it must not go on as if it had worked. An argument the method doesn't have is refused, with the signature; serde would have ignored it.
- `spec.methods`: the name, the tool it needs and its TypeScript declaration, for the methods this token may call.
- `spec.config`: the JSON Schema of shoes' config, the editor's own (`schema/`).
- `console`, `crypto.getRandomValues` (an integer typed array of 64 KiB at most, or it throws, as in a browser), `crypto.randomUUID`, `btoa`, `atob`. `Math.random` draws from the operating system too: the first agent that tried this made its listeners' passwords with it, and QuickJS's own is seeded with the time.

## The sandbox

Each run is a process: the hub starts its own binary as `signalbox sandbox` (hidden), through `/proc/self/exe` on Linux so that it works after an upgrade has replaced the file. They talk in lines of JSON over its stdin and stdout: the program, then calls and answers, then the end.

| Limit | |
|---|---|
| Environment, stderr | empty, discarded |
| Open files, processes (Linux), file size, core | 0, so a hole in the engine can't open a file or socket, or start anything |
| Memory | 64 MB, by the engine |
| The code's own time | 10 s; waiting for the hub isn't counted |
| Calls | 50 a run, none once it's 5 minutes old; a read 30 s, a write 160 s, as before |
| Runs | 8 at once on the hub; 4 at once and 120 a minute per token, as before |

**QuickJS-ng** (through `rquickjs`) over Boa: it has a memory limit, starts in well under a millisecond and says where an error is. It is C, and engines of its kind have had memory-safety bugs, which is why it isn't in the hub's process and why that process gives up its files and sockets before it reads any code. What's left: the process has the hub's user, and where the kernel lets a user trace their own processes (`kernel.yama.ptrace_scope` 0), a hole in the engine could reach the hub. Only holders of a token can send code.

Calls are answered one at a time, so `Promise.all` works but isn't faster.

## What gets worse

- **A retried run can apply twice.** 30 made a retried call harmless by requiring the revision the agent had read. Code reads the revision and writes in one run, so a run sent again reads the new one. A second entry, user or WireGuard client (on one listener) with the same name is refused, but `change_users` adds its days or quota again (as it did before). The answer's `changes` is there to look at before running code again, as the instructions say, and if the client cancels, the run makes no more calls.
- **A client's prompt shows code**, not a tool's name and arguments.
- **No `outputSchema`:** a result is whatever the code returns.
- **Agents set up for the old tools** (allowlists such as `mcp__shoes__get_status`) must allow `read` and `execute` instead.

## Acceptance criteria

- [x] `tools/list` has `read` for a read token, and `execute` too for an admin one, in under 8,000 bytes; every method is in the description of its tool. *`a_read_token_reads_and_nothing_more`*
- [x] A read token can't change anything or see `check_entry` or `get_logs`, and its `get_status` has none of shoes' words (as `GET status` since [36](36-server-health.md)); `read` changes nothing with an admin token. *The same test, and `status_tells_why_shoes_stopped_and_only_an_admin_its_words`.*
- [x] One run adds two listeners and lists them; the answer has its changes, also when the code fails after the first. *`code_chains_calls_and_the_answer_lists_its_changes`*
- [x] A change shoes refuses stops the code, with shoes' words in `details`. *`a_change_shoes_refuses_throws_what_it_said`*
- [x] 30's criteria hold through code: masked secrets kept on replace, audit and revisions named after the token, no client's or user's key in an answer. *The rest of `tests/mcp.rs`*
- [x] Code that loops (in JavaScript, in calls or in a regular expression), recurses, fills memory, never resolves or returns too much ends with an explanation, and the hub goes on. *`tests/sandbox.rs`*
- [x] The process can't open files or start processes. *`the_process_is_confined` (Linux)*
- [x] It works on Alpine (musl) as uid 65532, and after the binary is deleted under a running hub. *By hand, in a container with the pinned shoes.*
- [x] An agent that knows only the two tools adds a Shadowsocks and an HTTP listener and disables another. *By hand, with Claude Code: two reads, one run of five changes, nothing refused.*

## Where it is

`sidecar/src/sandbox.rs` (both ends of the pipe) and `sandbox.js` (what runs around the code); `http/mcp/mod.rs` (the tools, the rules every call keeps, the answer), `methods.rs` (the methods, still rmcp tools for their schemas and dispatch), `typescript.rs` (schemas to declarations).

## Follow-ups

- The operations only the HTTP API has: moving and adopting entries, the YAML editor's text, drift, sharing a listener with users.
- `spec.methods` gives entries and rows as `unknown`; they could have types.
