const MAX_NOTES = 40;
const LINES_SHOWN = 6;

/** Collects what an import skipped. The same reason on several lines becomes one sentence. */
export class Notes {
  private readonly byReason = new Map<string, Set<number>>();
  private readonly general = new Set<string>();

  /** `reason` is a full sentence, e.g. "MsgBox isn't supported, so it was skipped." */
  at(line: number, reason: string): void {
    const lines = this.byReason.get(reason);
    if (lines) lines.add(line);
    else if (this.byReason.size < 5000) this.byReason.set(reason, new Set([line]));
  }
  add(sentence: string): void {
    this.general.add(sentence);
  }
  list(): string[] {
    const located = [...this.byReason]
      .map(([reason, lines]) => ({ reason, lines: [...lines].sort((a, b) => a - b) }))
      .sort((a, b) => a.lines[0]! - b.lines[0]!)
      .map(({ reason, lines }) => `${lineLabel(lines)}: ${reason}`);
    const room = Math.max(MAX_NOTES - this.general.size, 1);
    const cut = located.length > room ? [...located.slice(0, room), `${located.length - room} more notes are not shown.`] : located;
    return [...this.general, ...cut];
  }
}

function lineLabel(lines: number[]): string {
  if (lines.length === 1) return `Line ${lines[0]}`;
  if (lines.length > LINES_SHOWN) return `Lines ${lines.slice(0, LINES_SHOWN).join(', ')} and ${lines.length - LINES_SHOWN} more`;
  return `Lines ${lines.slice(0, -1).join(', ')} and ${lines.at(-1)}`;
}
