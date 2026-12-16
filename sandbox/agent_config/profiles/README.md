# Product Profiles

Each child directory is a complete, self-contained OpenCode configuration root. Profiles are
packaged exactly as authored: none depends on another Profile's files, and nothing merges, filters,
rewrites or deletes Profile files at runtime.

| Profile | Product form | Serves Bundles |
|---|---|---|
| `lite` | Cloud-only, on qualifying hardware without a local Bundle | none |
| `standard` | Local ~4B-parameter model | `local-4b`, `local-gemma-4e4b` |
| `pro` | Local 26B-35B-class model, or a trusted edge model | `local-35b`, `local-27b`, `local-gemma4-26b-a4b`, `edge-qwen3-coder-next-80b`, `edge-qwen3.8-flash-next` |

Selection follows the committed Primary Bundle, or the hardware-qualified cloud-only Lite verdict
when no Bundle is available. Each Bundle in
`host/llmrouter_manager/src/llmrouter_manager/data/bundles.builtin.json` declares
`compatible_product_profiles`; ServiceHub commits the resolved Profile and its digest, and the
sandbox orchestrator verifies the digest and publishes the Profile's directory into the Runtime
generation's OpenCode config directory before OpenCode starts (see
[`sandbox/orchestrator/src/capability/`](../../orchestrator/src/capability/README.md)).
`capability_grade` is only an opaque tag on a Bundle; it never selects a Profile.

## Contract

Each `profile.json` conforms to `ProductProfileDescriptorSchema` in
`shared/contracts/src/capability/product-profile.ts`. It is strict: every field and feature flag is
required, unknown fields are rejected, and the only Profile IDs are `lite`, `standard` and `pro`.

Agents are defined only in `opencode.jsonc`. Sidecars a Profile needs are listed in
`profile.json` `required_sidecars`: `intent-classifier` and/or `hdr-sidecar`.

`package.json` must be byte-identical across the three Profiles, because the runtime reuses one
resolved OpenCode dependency root for whichever Profile is selected. Each Profile's
`lib/protected-source-access.ts` is a byte-identical leaf helper shared by the confirmation guard
and Pro's built-in default guard; custom-agent opt-in comes from the resolved
`confirm_file_protection` permission, not from the agent's prompt or model.

## Approved image delegation

After image approval, the agent calls `task(protected-file-agent)` as it does for
spreadsheets. The confirmation guard attaches the approved paths and keeps an
existing Default Agent `task` allowlist from being shadowed by the Profile's
catch-all deny in the reproduced workspace merge order. It does not change
explicit denies or rules inside `task`; put the inner `"*": "deny"` first in
a workspace `task` override. To debug a skipped handoff, check that the first
model request after approval advertises both `task` and the `protected-file-agent`
target, not just that the source Profile allows them.

The protected pipeline runs OCR inside Privacy Manager, not through an agent
tool. The profile prompts route the same 12 single-frame image extensions as
Privacy Manager through this pipeline. It leaves the source untouched and saves
a separate redacted PNG for local review. After review,
`plugins/93_protected_pipeline_terminal_guard.ts` forwards only the masked
transcript to Build and omits the original image paths using
`lib/protected-source-access.ts`.

With File Protection on, image approval is required even in a session pinned
to the local model. The raw-image checks also apply to Default and Coding Agent
shell commands in those sessions. This check is conservative: it can block a
command that names an image only as a destination, because it does not determine
whether arbitrary shell code reads or writes the path.

## Approved PDF, PPTX, and log delegation

For a PDF, PPTX, or log request approved with **Mask and analyze**, the coordinator may make one
`task(protected-file-agent)` handoff for the validated paths. It cannot run other tools in that
turn, even if the handoff is unavailable or fails. The coordinator presents a verified result
from the protected flow or reports that it could not analyze the file. A new user request can make
a fresh protection choice.

Selectable-text PDFs produce a masked transcript for the Build agent and a separate,
searchable PDF for the user. The copy keeps page dimensions and text positions where
supported, otherwise it uses the masked transcript in a text-only layout.
PPTX analysis uses a masked, slide-numbered text transcript only. A separate PowerPoint
copy is rebuilt from masked text and tables for user review; it may lose formatting and
other slide content. The chat masked summary shows only the transcript; the PowerPoint copy
remains in the export folder. Neither output includes notes, images, charts, hyperlinks, source
metadata, or other non-slide-text content. A presentation without extractable slide
text fails rather than falling back to the original. Review terms update both outputs;
terms that cannot be represented consistently in the copy are rejected.
A mixed batch uses transcript-only handoff for images, PPTX, and PDFs and reports
the companion outputs separately per file.

With File Protection on, logs also require approval for `local-model` sessions. After a decline,
the local-file agent's direct log, PPTX, and image reads are limited to the confirmed sources;
recursive `grep` excludes those formats. The Profile guard also limits `local_sensitive_read`
to confirmed source paths after a decline. The host grant is scoped to the declining session
and those source paths. A fallback created while protection was off does not authorize reads
after it is re-enabled.

With File Protection on, coordinator searches of source PDFs, PPTX, and logs require confirmation even
when the selected model is `local-model`, which can route to a remote Edge backend.
Recursive `grep` excludes PDFs, PPTX, logs, JSON, XML, and YAML even if an include glob requests
them, including project configuration files with those extensions. A direct search of an
authorized derived output remains available. With File Protection off, a Build session outside a
masked handoff can read these files; a masked handoff still blocks its original inputs if the
setting changes. File names alone do not distinguish project configuration from user data while
protection is on.

## Validation and packaging

```powershell
pnpm product-profiles:check
```

The validator is read-only. It checks the three directories, their descriptors, required files and
directories, local `{file:...}` references, symlinks (refused), `package.json` parity, and key
feature-to-agent/sidecar consistency.

The Windows build copies this directory unchanged into the ServiceHub payload
(`agent-config\profiles`). The Profile digest is SHA-256 over each Profile's sorted relative paths,
entry types and file bytes (not timestamps or permissions). `packaging/installer/build-servicehub.ps1`
computes it for the source and packaged copies (`shared/contracts/scripts/check-product-profile-parity.mjs`)
and fails if they differ; the orchestrator recomputes it at start-up. Digests are never written into `profile.json` or committed, so do not
hot-edit an installed Profile.

## Todo progress reminders

Each Profile ships `plugins/96_superclaw_todo_reminder.ts`. After a successful `todowrite`, it
attaches a progress reminder to a work-tool result once three later tool batches pass without
another update (one assistant response with several tools is one batch), and again after every
three further batches. A successful update resets the count. The plugin never changes task
statuses, never refuses a tool, and cannot force a `todowrite`.

At a normal final stop with unfinished todos it requests at most one extra reconciliation turn per
real user turn, asking for one accurate `todowrite` based on work already done. That turn is marked
with a persisted `superclaw_todo_final_reminder: { turnID }` part so it never recurses, even after a
restart. It does not run after cancellation, errors, non-normal stops, in child sessions, or for
structured output; a new user message supersedes it.

Reminders and their `superclaw_todo_reminder` metadata are persisted and appear in trajectory
exports; superseded reminder text is dropped only from outgoing model context. The plugin's state
survives compaction while running but can be lost on a restart after older history was compacted.
Its service log (`superclaw-todo-reminder`) reports `Todo reminder initialized`,
`Todo checklist recorded`, `Todo progress reminder attached` and
`Todo final reconciliation requested`.

Changes take effect only after rebuilding and redeploying the Profile and restarting its runtime.
To disable the plugin, remove it from each Profile and rebuild. Its mocked and packaged-runtime
tests run with `pnpm --dir tests/plugins test:ci` (internal test tree; the runtime subprocess test
runs only on Windows).

## File-size exception

`plugins/93_protected_pipeline_terminal_guard.ts` is above the 1500-line maximum in all three
Profiles. It holds the consumed-decline receipt lookup and child-session check that keep host
local-read grants working after plugin 08 consumes the shared decline token. It also calls the
image path helper at the existing Build handoff before forwarding the rewritten request.
Splitting its terminal and output-restore responsibilities is a separate change.
