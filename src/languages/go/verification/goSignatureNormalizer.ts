import type { SyntaxNode } from "../../../platform/treesitter/index.js";

/**
 * Tier 0 normalization of Go declaration ASTs into a stable, whitespace- and
 * comment-insensitive signature text. This is the Go "comparison
 * representation": pointer receivers stay visible (`*T`) so a pointer/value
 * receiver change is always a real signature change.
 */

export function isExportedGoIdent(name: string): boolean {
  const first = name[0];
  return first !== undefined && first >= "A" && first <= "Z";
}

export function normalizeAstTokens(node: SyntaxNode | null): string {
  if (node === null) return "";
  const tokens: string[] = [];
  const collect = (current: SyntaxNode): void => {
    if (current.type === "comment") return;
    if (current.childCount === 0) {
      const text = current.text.trim();
      if (text.length > 0) tokens.push(text);
      return;
    }
    for (let i = 0; i < current.childCount; i += 1) {
      const child = current.child(i);
      if (child !== null) collect(child);
    }
  };
  collect(node);
  return tokens
    .join(" ")
    .replaceAll(/\s+([,)\]}])/g, "$1")
    .replaceAll(/([(\[{])\s+/g, "$1")
    .replaceAll(/(\w)\s+\[/g, "$1[")
    .replaceAll(/\s*\.\s*/g, ".")
    .replaceAll(/\s*\*\s*/g, "*");
}

export function normalizeParameterList(paramList: SyntaxNode | null): string {
  if (paramList === null) return "()";
  const parts: string[] = [];
  for (let i = 0; i < paramList.namedChildCount; i += 1) {
    const param = paramList.namedChild(i);
    if (param === null || param.type === "comment") continue;
    if (param.type === "parameter_declaration" || param.type === "variadic_parameter_declaration") {
      const typeNode = param.childForFieldName("type");
      const prefix = param.type === "variadic_parameter_declaration" ? "..." : "";
      const typeText = typeNode !== null ? `${prefix}${normalizeAstTokens(typeNode)}` : normalizeAstTokens(param);
      let nameCount = 0;
      for (let j = 0; j < param.namedChildCount; j += 1) {
        const child = param.namedChild(j);
        if (child !== null && child.type === "identifier" && child !== typeNode) {
          nameCount += 1;
        }
      }
      const repeat = Math.max(1, nameCount);
      for (let k = 0; k < repeat; k += 1) {
        parts.push(typeText);
      }
    } else {
      parts.push(normalizeAstTokens(param));
    }
  }
  return `(${parts.join(", ")})`;
}

export function normalizeReceiver(receiverList: SyntaxNode | null): {
  readonly ownerName: string;
  readonly normalizedType: string;
} {
  if (receiverList === null) return { ownerName: "", normalizedType: "" };
  for (let i = 0; i < receiverList.namedChildCount; i += 1) {
    const param = receiverList.namedChild(i);
    if (param === null || param.type !== "parameter_declaration") continue;
    const typeNode = param.childForFieldName("type");
    if (typeNode === null) continue;
    const normalizedType = normalizeAstTokens(typeNode);
    const cleaned = normalizedType.replace(/^\*/, "").replace(/\[.*\]$/, "").trim();
    return { ownerName: cleaned, normalizedType };
  }
  return { ownerName: "", normalizedType: "" };
}
