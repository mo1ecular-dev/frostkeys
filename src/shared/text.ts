/** Characters that take up no room, turn text around, or look like a space. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u2800]/gu;
/**
 * Where such a character belongs: joining emoji, choosing how one looks, and shaping scripts such
 * as Persian and Hindi. Between Latin letters it could only hide something.
 */
const FINE = /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d(?=\p{Extended_Pictographic})|(?<=\p{Emoji})\ufe0f|(?<=[^\p{ASCII}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Common}\p{Script=Inherited}])[\u200c\u200d]/gu;

function replaceHidden(text: string, by: (char: string) => string): string {
  const fine = new Set([...text.matchAll(FINE)].map((m) => m.index));
  return text.replace(HIDDEN, (char, at: number) => (fine.has(at) ? char : by(char)));
}

const KEYS: Record<string, string> = { '\n': '[Enter]', '\t': '[Tab]' };
/** Text to be typed, with everything that cannot be seen spelled out, for someone deciding whether to allow it. */
export const spellOut = (text: string): string =>
  replaceHidden(text.replace(/\r\n?/g, '\n'), (c) => KEYS[c] ?? `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`);

/** A name on one line that reads as what it is. */
export const plainName = (text: string): string => replaceHidden(text.replace(/\p{Cc}+/gu, ' '), () => '');

/** Cyrillic and Greek letters that look like a Latin one, each followed by that one. */
const TWINS = new Map('аaеeоoрpсcуyхxіiјjѕsһhԁdԛqԝwвbкkмmнhтtαaβbεeζzηhιiκkμmνnοoρpτtυyχx'.match(/../gu)!.map((pair) => [pair[0]!, pair[1]!]));
/** The same for two names that a person could mistake for each other. */
export const lookOf = (name: string): string =>
  name.normalize('NFKC').replace(HIDDEN, '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[\u0370-\u052f]/g, (c) => TWINS.get(c) ?? c);
