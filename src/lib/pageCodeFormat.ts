export type PageCodeFormat = { prefix: string; suffix: string };
export type PageCodeUpdate = { pageCode: string; codeNumber: number; codeSeriesId: string; updatedAt: string };
export type PageCodeSeries = PageCodeFormat & { id: string; isDefault: boolean; lastNumber: number };
export type NotebookPageCodeChange = {
  codeSeries: PageCodeSeries[];
  pages: { id: string; pageCode: string; codeNumber: number; codeSeriesId: string; subject?: string }[];
};
type LegacyPage = { id: string; title: string; pageCode?: string; lockedAt?: string; finalizedAt?: string };
export type LegacyCodeRow = {
  id: string; title: string; code: string; subject: string; number: number; part: number; revision: number;
  issue: "" | "Duplicate page code" | "Page code already assigned" | "Check suffix" | "Check format";
  protectedReason: "" | "Locked page" | "Finalized page";
};

function literal(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function letterOrdinal(letters: string) {
  return [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
}

function positiveOrdinal(digits: string) {
  const value = Number(digits);
  return /^[1-9]\d*$/.test(digits) && value < 2147483647 ? value : null;
}

export function formatPageCode(format: PageCodeFormat, position: { number: number; part: number; revision: number }) {
  let letters = "";
  for (let part = position.part; part > 0; part = Math.floor((part - 1) / 26)) {
    letters = String.fromCharCode(65 + (part - 1) % 26) + letters;
  }
  return `${format.prefix}${position.number}${letters}${position.revision || ""}${format.suffix}`;
}

export function pageCodeSlot(number: number, part: number, revision: number) {
  return `${number}/${part}/${revision}`;
}

const editablePosition = "([1-9][0-9]*)(?:([a-z]{1,3})([0-9]*))?";
const shortPageCode = new RegExp("^" + editablePosition + "$", "i");

export function parsePageCodeEdit(value: string, format: PageCodeFormat, currentNumber: number) {
  const text = value.trim();
  const full = new RegExp("^" + literal(format.prefix) + editablePosition + literal(format.suffix) + "$", "i");
  const match = full.exec(text) ?? shortPageCode.exec(text) ?? (/^[a-z]/i.test(text) ? shortPageCode.exec(currentNumber + text) : null);
  if (!match) return null;
  const number = positiveOrdinal(match[1]);
  if (number === null) return null;
  const letters = (match[2] ?? "").toUpperCase();
  const digits = match[3] ?? "";
  const revision = digits ? positiveOrdinal(digits) : 0;
  if (revision === null) return null;
  return { code: `${format.prefix}${number}${letters}${digits}${format.suffix}`, number, part: letterOrdinal(letters), revision };
}

// Called only after parsing fails. Diagnose the editable part, including letter-only
// shorthand, so punctuation in a configured notebook prefix is never reported as invalid.
export function pageCodeEditError(value: string, format: PageCodeFormat, currentNumber: number) {
  const text = value.trim();
  if (!text) return "Enter a page code.";
  const { prefix, suffix } = format;
  const hasPrefix = !!prefix && text.toLowerCase().startsWith(prefix.toLowerCase());
  const hasSuffix = !!suffix && text.toLowerCase().endsWith(suffix.toLowerCase());
  if (hasPrefix && suffix && !hasSuffix) return `Finish the full page code with “${suffix}”, or enter just the number and letters.`;

  if (hasSuffix && prefix && !hasPrefix) return `Start the full page code with “${prefix}”, or omit the suffix too.`;

  const position = text.slice(hasPrefix ? prefix.length : 0, hasSuffix ? -suffix.length : undefined);
  const shorthand = !hasPrefix && !hasSuffix && currentNumber > 0 && /^[a-z]/i.test(position);
  const candidate = shorthand ? currentNumber + position : position;
  const example = `${prefix}${currentNumber || 1}A${suffix}`;
  const match = /^(\d+)([a-z]*)(\d*)([\s\S]*)$/i.exec(candidate);
  if (!match) return `Start the numbered part of the page code with a positive whole number, as in ${example}.`;

  const [, number, letters, revision, rest] = match;
  if (!positiveOrdinal(number)) return ordinalError("page number", number);
  if (letters.length > 3) return "A page code can have up to three letters after the page number.";
  if (revision && !positiveOrdinal(revision)) return ordinalError("revision number", revision);
  if (revision && /^[a-z]/i.test(rest)) {
    const valid = `${prefix}${number}${letters.toUpperCase()}${revision}${suffix}`;
    return `“${rest[0]}” comes after the revision number ${revision}. Put the letters before the revision number, as in ${valid}.`;
  }
  if (/^\s/.test(rest)) return "Remove the space from the numbered part of the page code.";
  return "Use only digits 0–9 and letters A–Z in the numbered part of the page code.";
}

function ordinalError(part: string, digits: string) {
  if (digits === "0") return `The ${part} must be at least 1.`;
  if (digits.startsWith("0")) return `Remove the leading zero from the ${part}.`;
  return `The ${part} must be 2,147,483,646 or less.`;
}

export function inspectLegacyCodes(pages: readonly LegacyPage[], format: PageCodeFormat) {
  const rows: LegacyCodeRow[] = [];
  let highest = 0;
  const families = new Map<number, number>();
  const slotCounts = new Map<string, number>();
  const issuedLabels = new Set(pages.flatMap(page => page.pageCode ? [page.pageCode.toLowerCase()] : []));
  const issuedSlots = new Set<string>();
  if (format.prefix) {
    const head = new RegExp("^" + literal(format.prefix) + "(\\d+)", "i");
    const complete = new RegExp("^" + literal(format.prefix) + "(\\d+)(?:([a-z]+?)(\\d*))?" + literal(format.suffix) + "(?=$|[\\s:;.,(/_–—-])", "i");
    for (const page of pages) {
      if (page.pageCode) {
        const issued = parsePageCodeEdit(page.pageCode, format, 0);
        if (issued && issued.code.toLowerCase() === page.pageCode.toLowerCase()) issuedSlots.add(pageCodeSlot(issued.number, issued.part, issued.revision));
        continue;
      }
      const title = page.title.trimStart();
      const match = complete.exec(title);
      const start = match ?? head.exec(title);
      if (!start) continue;
      const number = Number(start[1]);
      if (number < 1 || number >= 2147483647) continue;
      // A different fixed suffix belongs to a different series.
      if (!match && format.suffix) continue;
      const letters = (match?.[2] ?? "").toUpperCase();
      const part = letters.length > 3 ? 1 : letterOrdinal(letters);
      const revision = match?.[3] ? positiveOrdinal(match[3]) : 0;
      const tail = title.slice(start[0].length);
      const dashedNumber = tail.match(/^\s*[-–—]\s*\d+/)?.[0];
      const issue = !match || start[1] !== String(number) || letters.length > 3 || dashedNumber
        ? "Check format" : revision === null ? "Check suffix" : "";
      // Show the whole unrecognized label in the preview, including forms like 4+5 and 43-2.
      const unparsed = !match ? tail.match(/^[^\s:;.,(/_–—-]+/)?.[0] : "";
      const token = start[0] + (dashedNumber ?? unparsed ?? "");
      const subject = title.slice(token.length).replace(/^[\s:–—-]+/, "");
      highest = Math.max(highest, number);
      families.set(number, Math.max(part, families.get(number) ?? 1));
      if (!issue && revision !== null) {
        const slot = pageCodeSlot(number, part, revision);
        slotCounts.set(slot, (slotCounts.get(slot) ?? 0) + 1);
      }
      const protectedReason = page.finalizedAt ? "Finalized page" : page.lockedAt ? "Locked page" : "";
      rows.push({ id: page.id, title: page.title, number, part, revision: issue ? 0 : revision ?? 0, code: token, subject, issue, protectedReason });
    }
  }
  for (const row of rows) {
    if (row.issue) continue;
    const key = row.code.toLowerCase();
    const slot = pageCodeSlot(row.number, row.part, row.revision);
    if (issuedLabels.has(key) || issuedSlots.has(slot)) row.issue = "Page code already assigned";
    else if ((slotCounts.get(slot) ?? 0) > 1) row.issue = "Duplicate page code";
  }
  return { rows, families, highest };
}
