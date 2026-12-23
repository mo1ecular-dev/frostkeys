/** Splits a command line the way Windows programs do (CommandLineToArgvW and the C runtime). */
export function splitArgs(line: string): string[] {
  const args: string[] = [];
  let current = '';
  let started = false;
  let quoted = false;
  for (let i = 0; i < line.length; ) {
    const c = line[i]!;
    if (!quoted && (c === ' ' || c === '\t' || c === '\n' || c === '\r')) {
      if (started) args.push(current);
      current = '';
      started = false;
      i++;
      continue;
    }
    started = true;
    if (c === '\\') {
      let slashes = 0;
      while (line[i] === '\\') { slashes++; i++; }
      // Backslashes are only special in front of a quote.
      if (line[i] !== '"') {
        current += '\\'.repeat(slashes);
        continue;
      }
      current += '\\'.repeat(slashes >> 1);
      if (slashes % 2) {
        current += '"';
        i++;
      }
      continue;
    }
    if (c === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        quoted = !quoted;
      }
      i++;
      continue;
    }
    current += c;
    i++;
  }
  if (started) args.push(current);
  return args;
}

/**
 * Command line for cmd.exe that runs a batch file with arguments, or null when an argument could
 * be read by cmd as something other than text. Batch files re-read their arguments, so quoting
 * alone does not make characters such as % or " safe.
 */
export function batchCommand(file: string, args: readonly string[]): string[] | null {
  if (/["%\r\n\0]/.test(file) || args.some((a) => /["%!^&|<>\r\n\0]/.test(a))) return null;
  const quoted = args.map((a) => (/^[\w./:\\+@-]+$/.test(a) ? a : `"${a}"`));
  // /d skips AutoRun commands, /v:off keeps ! literal, /s strips only the outer quotes.
  return ['/d', '/v:off', '/s', '/c', `"${[`"${file}"`, ...quoted].join(' ')}"`];
}
