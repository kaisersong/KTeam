/** Display only. Never feed the annotated text back to a tool or approval decision. */
export const approvalInvisibleWarning = "含隐藏或方向控制字符，请核对后再批准";

const hidden = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;

export type ApprovalTextToken =
  | { kind: "text"; text: string }
  | { kind: "control"; codePoint: number; label: string };

export function hasApprovalControl(value: unknown): boolean {
  return typeof value === "string" && hidden.test(value);
}

// JSON.stringify escapes C0 controls. Decode only hidden characters in valid
// parameter JSON, consuming escaped backslashes in pairs to protect literal text.
export function approvalParameterText(display: string): string {
  if (!/\\[ubf]/.test(display)) return display;
  try { JSON.parse(display); } catch { return display; }
  return display.replace(/\\(?:\\|[bf]|u[dD][bB]40\\u[dD][cC][0-7][\da-fA-F]|u[\da-fA-F]{4})/g, escape => {
    const char: string = JSON.parse('"'+escape+'"');
    return hidden.test(char) ? char : escape;
  });
}

export function approvalTextTokens(value: string): ApprovalTextToken[] {
  const tokens: ApprovalTextToken[] = [];
  let start = 0;
  for (const match of value.matchAll(new RegExp(hidden.source, "gu"))) {
    if (match.index > start) tokens.push({kind: "text", text: value.slice(start, match.index)});
    const codePoint = match[0].codePointAt(0)!;
    tokens.push({kind: "control", codePoint, label: "U+" + codePoint.toString(16).toUpperCase().padStart(4, "0")});
    start = match.index + match[0].length;
  }
  if (start < value.length) tokens.push({kind: "text", text: value.slice(start)});
  return tokens;
}

export function annotateApprovalText(value: string): string {
  if (!hidden.test(value)) return value;
  return approvalTextTokens(value).map(token =>
    token.kind === "text" ? token.text : "⟪" + token.label + "⟫"
  ).join("");
}
