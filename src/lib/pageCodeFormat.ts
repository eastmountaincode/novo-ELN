export type PageCodeFormat = { prefix: string; suffix: string };
export type PageCodeSeries = PageCodeFormat & { id: string; isDefault: boolean; lastNumber: number };
type LegacyPage = { id: string; title: string; pageCode?: string; lockedAt?: string; finalizedAt?: string };
export type LegacyCodeRow = {
  id: string; title: string; code: string; subject: string; number: number; part: number;
  issue: "" | "Duplicate code" | "Code already assigned" | "Check suffix" | "Check format";
  protectedReason: "" | "Locked page" | "Finalized page";
};

function literal(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function inspectLegacyCodes(pages: readonly LegacyPage[], format: PageCodeFormat) {
  const rows: LegacyCodeRow[] = [];
  let highest = 0;
  const families = new Map<number, number>();
  const counts = new Map<string, number>();
  const partCounts = new Map<string, number>();
  const issuedLabels = new Set(pages.flatMap(page => page.pageCode ? [page.pageCode.toLowerCase()] : []));
  if (format.prefix) {
    const head = new RegExp("^" + literal(format.prefix) + "(\\d+)", "i");
    const tail = new RegExp("^([a-z]*?)(\\d*)" + literal(format.suffix) + "(?=$|[\\s:;.,(/_–—-])", "i");
    for (const page of pages) {
      if (page.pageCode) continue;
      const title = page.title.trimStart();
      const start = head.exec(title);
      if (!start) continue;
      const number = Number(start[1]);
      if (number < 1 || number >= 2147483647) continue;
      const rest = title.slice(start[0].length);
      const end = tail.exec(rest);
      // A different fixed suffix belongs to a different series.
      if (!end && format.suffix) continue;
      const letters = (end?.[1] ?? "").toUpperCase();
      const part = letters.length > 3 ? 1 : [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) || 1;
      const token = start[0] + (end?.[0] ?? "");
      const subject = title.slice(token.length).replace(/^[\s:–—-]+/, "");
      const issue = !end || start[1] !== String(number) || letters.length > 3 || /^\s*[-–—]\s*\d/.test(title.slice(token.length))
        ? "Check format" : end[2] ? "Check suffix" : "";
      highest = Math.max(highest, number);
      families.set(number, Math.max(part, families.get(number) ?? 1));
      const code = token.toLowerCase();
      counts.set(code, (counts.get(code) ?? 0) + 1);
      if (!issue) {
        const slot = `${number}/${part}`;
        partCounts.set(slot, (partCounts.get(slot) ?? 0) + 1);
      }
      const protectedReason = page.finalizedAt ? "Finalized page" : page.lockedAt ? "Locked page" : "";
      rows.push({ id: page.id, title: page.title, number, part, code: token, subject, issue, protectedReason });
    }
  }
  for (const row of rows) {
    if (row.issue) continue;
    const key = row.code.toLowerCase();
    if (issuedLabels.has(key)) row.issue = "Code already assigned";
    else if ((counts.get(key) ?? 0) > 1 || (partCounts.get(`${row.number}/${row.part}`) ?? 0) > 1) row.issue = "Duplicate code";
  }
  return { rows, families, highest };
}

export function eligibleFollowUps(pages: readonly (LegacyPage & { codeSeriesId?: string })[], series: readonly PageCodeSeries[]) {
  const ids = new Set<string>();
  if (!series.some(s => s.isDefault)) return ids;
  const local = new Set(series.map(s => s.id));
  for (const page of pages) if (page.codeSeriesId && local.has(page.codeSeriesId)) ids.add(page.id);
  const candidates = new Map<string, boolean>();
  for (const format of series) {
    for (const row of inspectLegacyCodes(pages, format).rows) {
      candidates.set(row.id, !candidates.has(row.id) && !row.issue);
    }
  }
  for (const [id, eligible] of candidates) if (eligible) ids.add(id);
  return ids;
}
