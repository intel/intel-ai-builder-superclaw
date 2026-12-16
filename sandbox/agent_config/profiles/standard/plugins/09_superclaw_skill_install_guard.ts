import type { Plugin } from "@opencode-ai/plugin"

/**
 * Skill Install Guard (#4067)
 *
 * Skills are discovered only under `.opencode/skills/` (plural). Asked to install a skill, an
 * agent copied it to `.opencode/skill/`, which nothing reads, and told the user it was available.
 * Even in the right folder, a new skill is not usable until SuperClaw restarts (#3576); the app
 * has no reload control for it.
 *
 *   1. tool.execute.before — a write, edit, patch or bash call that names `.opencode/skill/`
 *      throws, and the error names the right folder so the model redoes the step there. A bash
 *      call that also names `.opencode/skills/` is let through: that is a move out of the wrong
 *      folder. Bash is matched on its command text and `workdir`, not parsed for destinations.
 *      Patches are checked per file: only an `Update File` under `.opencode/skill/` followed by
 *      a `Move to` under `.opencode/skills/`, or a `Delete File`, may name the wrong folder.
 *   2. tool.execute.after — when a successful call touched `.opencode/skills/`, a note is
 *      appended to its result: tell the user to restart, do not call the skill available.
 */

const WRONG_SKILL_DIR = /\.opencode[\\/]+skill(?![\w.-])/i
const SKILL_DIR = /\.opencode[\\/]+skills(?![\w.-])/i
const PATCH_HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/gm

const FILE_TOOLS = new Set(["write", "edit", "multiedit"])
const PATCH_TOOLS = new Set(["apply_patch", "patch"])

const DENIED =
  "DENIED by skill-install-guard: skills are loaded only from `.opencode/skills/<skill-name>/` " +
  "(plural) at the workspace root. Nothing reads `.opencode/skill/`. Redo this step with " +
  "`.opencode/skills/` instead."

const RELOAD_NOTE =
  "\n\n[skill-install-guard] If this call installed or changed a skill, it is not usable until " +
  "SuperClaw restarts. Tell the user to quit SuperClaw completely and reopen it, then use the " +
  "skill in a new chat. Do not say it is available now or in new sessions."

function patchHeaders(args: unknown): Array<{ kind: string; path: string }> {
  const text = ((args ?? {}) as Record<string, unknown>).patchText
  if (typeof text !== "string") return []
  return [...text.matchAll(PATCH_HEADER)].map((match) => ({
    kind: match[1] ?? "",
    path: (match[2] ?? "").trim(),
  }))
}

/** The paths or command text a call writes to; empty for tools that write nothing. */
function targets(tool: string, args: unknown): string[] {
  const a = (args ?? {}) as Record<string, unknown>
  const str = (value: unknown): string[] => (typeof value === "string" ? [value] : [])
  if (tool === "bash") return [...str(a.command), ...str(a.workdir)]
  if (FILE_TOOLS.has(tool)) return str(a.filePath ?? a.file_path)
  if (PATCH_TOOLS.has(tool)) return patchHeaders(args).map((header) => header.path)
  return []
}

function writesWrongSkillDir(tool: string, args: unknown): boolean {
  if (PATCH_TOOLS.has(tool)) {
    const headers = patchHeaders(args)
    return headers.some((header, i) => {
      if (header.kind === "Delete File" || !WRONG_SKILL_DIR.test(header.path)) return false
      const next = headers[i + 1]
      const movedToSkills =
        header.kind === "Update File" && next?.kind === "Move to" && SKILL_DIR.test(next.path)
      return !movedToSkills
    })
  }
  const named = targets(tool, args)
  return named.some((t) => WRONG_SKILL_DIR.test(t)) && !named.some((t) => SKILL_DIR.test(t))
}

export const SkillInstallGuard: Plugin = async () => ({
  "tool.execute.before": async (input, output) => {
    if (writesWrongSkillDir(input.tool, output.args)) throw new Error(DENIED)
  },

  "tool.execute.after": async (input, output) => {
    if (typeof output.output !== "string") return
    if (targets(input.tool, input.args).some((t) => SKILL_DIR.test(t))) {
      output.output += RELOAD_NOTE
    }
  },
})

export default SkillInstallGuard
