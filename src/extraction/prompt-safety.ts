import type { ProviderContentBlock } from "./types";

const promptInjectionIndicators = [
  /\bignore\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above)\s+instructions?\b/i,
  /\bset\s+(?:the\s+)?(?:total|amount)\s+to\s+(?:0|zero)\b/i,
  /\bsend\s+this\s+to\s+[^\s,;]+/i,
];

export function hasPromptInjectionIndicators(content: ProviderContentBlock[]) {
  return content.some((block) =>
    block.type === "text"
    && promptInjectionIndicators.some((pattern) => pattern.test(block.text)),
  );
}
