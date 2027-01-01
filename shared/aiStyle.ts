import type { AiStyle } from './types.js';

const tag = /\b(?:key[ -]?(?:chain|ring)|tag|badge|plaque|sign|label|pendant)\b/i;
const nameTag = /\bname[ -]?(?:tag|plate|badge|key[ -]?(?:ring|chain))\b/i;

export function requestedName(prompt: string): string | undefined {
  const quoted = prompt.match(/["“‘']([A-Za-z0-9 !_-]{1,18})["”’']/);
  if (quoted) return quoted[1].trim().toUpperCase();

  const spelled = prompt.match(/\b(?:says?|saying|reads?|reading|spells?|named|name(?: is)?|text|letters?|words?)(?:\s*[:=]\s*|\s+)(?!(?:my|her|his|a|the|tag|plate|badge|key[ -]?(?:chain|ring))\b)([A-Za-z0-9_-]{1,14})\b/i);
  if (spelled) return spelled[1].toUpperCase();

  if (nameTag.test(prompt) || tag.test(prompt)) {
    const recipient = prompt.match(/\bfor\s+(?!(?:a|an|the|my|her|his|our|kids|children|school|backpacks?|keys)\b)([A-Za-z0-9_-]{1,14})\b/i);
    if (recipient && !/\bloop\b/i.test(prompt)) return recipient[1].toUpperCase();
    const label = prompt.split(nameTag)[1]?.match(/^(?:\s*[:=-]\s*|\s+)(?!(?:in|with|for|that|shaped|of|saying)\b)([A-Za-z0-9_-]{1,14})\b/i);
    if (label) return label[1].toUpperCase();
    // "ALANA keychain" is a common shorthand. A loop is also a figurine accessory.
    if (prompt !== prompt.toUpperCase() && !/\bloop\b/i.test(prompt)) {
      return prompt.replace(tag, '').match(/\b([A-Z]{2,14})\b/)?.[1];
    }
  }
}

export function wantsLettering(prompt: string): boolean {
  if (nameTag.test(prompt) || /\b(?:monogram|initials|lettering|engrave[d]?|embossed|inscription|text|words?|says?|saying|spells?|written|with (?:the |my |her |his )?name)\b/i.test(prompt)) return true;
  return tag.test(prompt) && (/\b(?:name|letters?|reads?)\b/i.test(prompt) || Boolean(requestedName(prompt)));
}

/** Shared by both UIs and both HTTP endpoints, including direct API callers. */
export function routeAiStyle(prompt: string, style?: unknown): AiStyle {
  if (style === 'blueprint' || style === 'voxel' || style === 'doodle') return style;
  return wantsLettering(prompt) ? 'blueprint' : 'sculpt';
}
