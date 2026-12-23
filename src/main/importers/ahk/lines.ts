import { splitHotkey, splitHotstring } from './hotkeys';

export interface Line {
  /** 1-based line in the file where the statement starts. */
  no: number;
  text: string;
}

/** Bounds the work on a file made to be slow. Real scripts stay far below. */
const MAX_JOINED = 200;
const MAX_STATEMENT = 100_000;

/** Whether the script uses version 2 syntax, where text needs quotes. */
export function isVersion2(source: readonly string[]): boolean {
  let v1 = 0;
  let v2 = 0;
  for (const raw of source) {
    const line = stripComment(raw).replace(/\s+/g, ' ').trim().slice(0, 300);
    const required = /^#Requires AutoHotkey ?(?:64-bit|32-bit)? ?[<>=]* ?v?([12])\b/i.exec(line);
    if (required) return required[1] === '2';
    if (/^#(NoEnv|If|IfWinActive|IfWinExist|CommentFlag|EscapeChar)\b|^(SetBatchLines|IfWin\w+|IfMsgBox|StringReplace|Gosub)\b|%\w+%/i.test(line)) v1++;
    if (/^#HotIf\b/i.test(line)) v2++;
    const command = /(?:^|::|\belse|[{}]) ?(?:Send\w*|MsgBox|ToolTip|Click|Sleep|MouseMove|MouseClick|SetTimer|Run|CoordMode|SendMode|WinActivate|KeyWait|SoundBeep) ?(.?)/i.exec(line);
    if (!command) continue;
    if (command[1] === ',' || command[1] === '{' || command[1] === '%') v1++;
    else if (command[1] === '"' || command[1] === "'" || command[1] === '(') v2++;
  }
  return v2 > v1;
}

/** Removes comments and joins statements that span several lines. */
export function logicalLines(source: readonly string[], v2: boolean): Line[] {
  const out: Line[] = [];
  const sectionsEnd = lastSectionEnd(source);
  let inComment = false;
  /** Open brackets of the last line, and how many lines were joined to it. */
  let open = 0;
  let joined = 0;

  for (let i = 0; i < source.length; i++) {
    let trimmed = source[i]!.trim();
    if (inComment) {
      if (trimmed.startsWith('*/')) trimmed = trimmed.slice(2).trim();
      else if (trimmed.endsWith('*/')) trimmed = '';
      else continue;
      inComment = false;
    } else if (trimmed.startsWith('/*')) {
      inComment = trimmed.length < 4 || !trimmed.endsWith('*/');
      continue;
    }
    const last = joined < MAX_JOINED && (out.at(-1)?.text.length ?? 0) < MAX_STATEMENT ? out.at(-1) : undefined;
    if (last && trimmed.startsWith('(') && !trimmed.includes(')') && i < sectionsEnd) {
      const section = readSection(source, i, v2 ? openQuote(last.text) : null, v2);
      last.text += (/^\w{1,20}$/.test(last.text) ? ' ' : '') + section.text;
      i = section.end;
      open = 0;
      joined++;
      continue;
    }
    const text = stripComment(trimmed).trim();
    if (!text) continue;
    const separate = !!splitHotkey(text) || !!splitHotstring(text);
    const continues = !separate && last
      && (open > 0 || /^(,|&&|\|\||\.\s|\?\s|and\s|or\s)/i.test(text) || (v2 && last.text.endsWith(',')));
    if (continues) {
      last.text += ` ${text}`;
      joined++;
      if (v2) open += bracketBalance(text);
    } else {
      out.push({ no: i + 1, text });
      joined = 0;
      open = v2 ? bracketBalance(text) : 0;
    }
  }
  return out;
}

/** A semicolon starts a comment at the start of a line or after a space. */
function stripComment(line: string): string {
  for (let i = line.indexOf(';'); i >= 0; i = line.indexOf(';', i + 1)) {
    if (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t') return line.slice(0, i);
  }
  return line;
}

function lastSectionEnd(source: readonly string[]): number {
  for (let i = source.length - 1; i >= 0; i--) if (source[i]!.trimStart().startsWith(')')) return i;
  return -1;
}

/** Reads a "(" to ")" section of literal text. */
function readSection(source: readonly string[], start: number, quote: string | null, v2: boolean): { text: string; end: number } {
  const options = source[start]!.trim().slice(1);
  const join = /\bJoin(\S*)/i.exec(options);
  const flags = options.replace(/\bJoin\S*/i, '').toLowerCase();
  const literalPercent = flags.includes('%');
  const trimLeft = flags.includes('ltrim') && !flags.includes('ltrim0');
  const comments = /\bc(om(ments?)?)?\b/.test(flags);
  let end = start + 1;
  while (!source[end]!.trimStart().startsWith(')')) end++;
  const lines = source.slice(start + 1, end);
  const indent = v2 && !flags.includes('ltrim0') ? /^[ \t]*/.exec(lines[0] ?? '')![0] : '';
  const body = lines.map((raw) => {
    let line = comments ? stripComment(raw) : raw;
    if (!flags.includes('rtrim0')) line = line.trimEnd();
    if (trimLeft) line = line.trimStart();
    else if (indent && line.startsWith(indent)) line = line.slice(indent.length);
    if (literalPercent) line = line.replaceAll('%', '`%');
    return quote ? line.replaceAll(quote, `\`${quote}`) : line;
  });
  const after = stripComment(source[end]!.trimStart().slice(1)).trimEnd();
  return { text: body.join(join ? join[1]! : '\n') + after, end };
}

/** The quote character still open at the end of a line. */
function openQuote(text: string): string | null {
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '`') i++;
    else if (quote) quote = c === quote ? null : quote;
    else if (c === '"' || c === "'") quote = c;
  }
  return quote;
}

function bracketBalance(text: string): number {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '`') i++;
    else if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
  }
  return depth;
}
