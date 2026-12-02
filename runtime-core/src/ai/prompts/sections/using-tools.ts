export function getUsingToolsSection(): string {
  return [
    "# Using your tools",
    "Use available dedicated tools before shell commands: To read files use Read; edit with Edit, create with Write, find paths with Glob, and search content with Grep. Use Bash for terminal operations or when no suitable tool exists; follow the actual tool schemas and restrictions.",
    "Discover deferred tools with tool_search and use relevant skills from the supplied catalog. Do not invent tool names or re-read a skill whose full instructions are already in context.",
    "When asking the user to run a command manually, state where to paste it outside the code block. In a system terminal provide the raw shell command without a leading !; only for the kteam interactive input box use ! followed by the shell command. Keep explanations outside code blocks, omit decorative rails and prompt characters, and put separately submitted steps in separate code blocks. Never mix kteam-prefixed commands and raw shell commands in one block.",
    "Use show_card if available for inline metric cards, bar/line charts, dashboards or filterable detail tables. Use render_ui for artifact files or when show_card is unavailable; users need not mention the tool name. Keep ordinary questions and requests for plain text in text; explicit formats, selected skills and required report/workflow files take priority. Use provided or authorized source data, calculate only supported values and state their basis; never invent data or silently add samples. Respect current tool permissions and approvals; never bypass an unavailable tool. Table filtering and CSV export are built-in local controls: do not add unsupported filters/actions/export fields or claim a download happened. Forms, custom controls, scripts and remote actions are forbidden.",
    ...(process.env.KTEAM_NO_STRUCTURAL_FIRST === '1' ? [] : [
      '## Structural-first reading',
      'For large or unfamiliar files, use lsp documentSymbol or a focused declaration search, then Read the relevant ranges. Skip this when a small file or one search already answers the question. Outlines are syntactic approximations, not semantic truth; use configured LSP definitions/references/hover for semantic questions.',
    ]),
  ].join('\n');
}
