/**
 * AIs copy text with the plain marks of a keyboard: a straight quote where the file has a curly one, "-" for a long dash, a normal space for a
 * special one. Such an edit was refused although its place was clear. Every special mark counts here as its plain twin, one character for one,
 * so a position in the plain text is the same position in the real text.
 */
const TWIN: [RegExp, string][] = [[/[\u2018\u2019\u201A\u201B]/g, "'"], [/[\u201C\u201D\u201E\u201F]/g, '"'], [/[\u2010-\u2015\u2212]/g, "-"], [/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " "]];
export const plain = (s: string): string => TWIN.reduce((t, [re, to]) => t.replace(re, to), s);
/** What was not to be changed keeps the marks of the file: the start, the end, and whole lines that are the same apart from them. */
export function keepMarks(was: string, now: string): string {
  if (plain(was) === was) return now; if (plain(was) === plain(now)) return was;
  const end = (s: string) => /[ \t\r]*$/.exec(s)![0]; if (end(was) !== end(now)) was = was.slice(0, was.length - end(was).length); // other blanks at the end do not hide that the rest is the same
  const a = plain(was), b = plain(now);
  let head = 0; const most = Math.min(a.length, b.length); while (head < most && a[head] === b[head]) head++;
  let tail = 0; while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const own = new Map<string, string[]>(); for (const l of was.slice(head, was.length - tail).split("\n")) if (plain(l) !== l) own.set(plain(l), [...(own.get(plain(l)) ?? []), l]);
  const mid = now.slice(head, now.length - tail).split("\n").map((l) => own.get(plain(l))?.shift() ?? l).join("\n");
  return was.slice(0, head) + mid + (tail ? was.slice(was.length - tail) : "");
}
/** Is the new text of an edit in the file already? Only for text long enough to mean it. */
export const isThere = (text: string, now: string): boolean => now.trim().length >= 20 && plain(text).includes(plain(now).trim());
