import type { z } from 'zod';

/** The first thing wrong with some input as a sentence, such as "Step 3.1: ms is missing." */
export function problem(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'The input is not valid.';
  const { item, field } = place(issue.path);
  const what = [field, reason(issue)].filter(Boolean).join(' ');
  const text = item ? `${item}: ${what}` : what;
  return text.endsWith('.') ? text : `${text}.`;
}

/** ["steps", 2, "steps", 0, "ms"] is the field "ms" of "Step 3.1". A list of steps on its own starts at the number. */
function place(path: readonly PropertyKey[]): { item: string; field: string } {
  const numbers: number[] = [];
  let kind = 'Step';
  let i = 0;
  for (; i < path.length; i++) {
    const [part, next] = [path[i], path[i + 1]];
    if (typeof part === 'number' && !(typeof path[i - 1] === 'number')) numbers.push(part + 1);
    else if ((part === 'steps' || part === 'edits') && typeof next === 'number') kind = part === 'edits' ? 'Edit' : kind;
    else break;
  }
  const field = path.slice(i).map((p) => (typeof p === 'number' ? p + 1 : String(p))).join(' ');
  return { item: numbers.length ? `${kind} ${numbers.join('.')}` : '', field };
}

function reason(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return /received undefined$/.test(issue.message) ? 'is missing' : `must be ${article(issue.expected)}`;
    case 'too_small':
      if (issue.origin === 'number') return `must be at least ${issue.minimum}`;
      return issue.minimum === 1 ? 'must not be empty' : `needs ${issue.minimum} values`;
    case 'too_big':
      return issue.origin === 'number' ? `must be at most ${issue.maximum}` : `is too long, ${issue.maximum} is the most`;
    case 'invalid_value':
      return `must be ${issue.values.map((v) => JSON.stringify(v)).join(', ').replace(/, (?=[^,]*$)/, ' or ')}`;
    default:
      return issue.message;
  }
}

const article = (type: string): string =>
  type === 'array' ? 'a list' : type === 'int' ? 'a whole number' : /^[aeiou]/.test(type) ? `an ${type}` : `a ${type}`;
