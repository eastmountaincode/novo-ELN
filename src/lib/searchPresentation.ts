import type { SearchField, SearchMatchRange, SearchResult } from "./types";

// Search matches the combined title. Keep highlights attached to the text they matched after splitting it.
export function splitSearchPageCode(result: SearchResult, code: string, subject: string): SearchResult {
  const start = result.title.length - result.title.trimStart().length;
  const offset = result.title.length - subject.length;
  if (offset < start + code.length || !result.title.startsWith(code, start) || !result.title.endsWith(subject)) return result;
  const ranges = result.highlights?.title ?? [];
  const clipped = (from: number, to: number): SearchMatchRange[] => ranges
    .filter(([left, right]) => left < to && right > from)
    .map(([left, right]) => [Math.max(from, left) - from, Math.min(to, right) - from]);
  return { ...result, pageCode: code, title: subject, highlights: {
    code: clipped(start, start + code.length), title: clipped(offset, result.title.length), snippet: result.highlights?.snippet ?? [],
  } };
}

const excerptFields: SearchField[] = ["title", "body", "attachments", "tags"];

function fold(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

function matchPattern(terms: string[]) {
  const alternatives = [...new Set(terms.map(fold).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  return alternatives.length ? new RegExp(alternatives.join("|"), "u") : null;
}

// Folded letters may occupy a different number of UTF-16 units in the original.
function originalRange(text: string, folded: string, start: number, end: number): SearchMatchRange {
  if (folded === text || !/[^\x00-\x7f]/.test(text)) return [start, end];
  let offset = 0;
  let originalStart = 0;
  for (const character of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const next = offset + fold(character[0]).length;
    if (offset <= start && start < next) originalStart = character.index;
    if (end <= next) return [originalStart, character.index + character[0].length];
    offset = next;
  }
  return [originalStart, text.length];
}

function highlightRanges(text: string, pattern: RegExp | null): SearchMatchRange[] {
  if (!pattern || !text) return [];
  const folded = fold(text);
  return Array.from(folded.matchAll(new RegExp(pattern.source, "gu")), match =>
    originalRange(text, folded, match.index, match.index + match[0].length));
}

function passage(text: string, [start, end]: SearchMatchRange) {
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const nextBreak = text.indexOf("\n", end);
  const lineEnd = nextBreak < 0 ? text.length : nextBreak;
  const from = Math.max(lineStart, start - 60);
  const to = Math.min(lineEnd, end + 100);
  return (from > lineStart ? "…" : "") + text.slice(from, to).replace(/\s+/g, " ").trim() + (to < lineEnd ? "…" : "");
}

export function createSearchPresentation(query: string, tokens: string[], scope: { fields?: string[]; includeTerms?: string[]; tags?: string[] }) {
  const fields = excerptFields.filter(field => !scope.fields?.length || scope.fields.includes(field));
  const includes = scope.includeTerms ?? [];
  const phrases = [query, ...includes].filter(term => term && !term.includes("*"));
  const terms = [...phrases, ...tokens, ...includes.flatMap(term => term.split(/[\s*]+/))];
  const phrase = matchPattern(phrases);
  const words = matchPattern(terms);
  const tagFilter = matchPattern(scope.tags ?? []);

  return (row: Record<string, string>): Pick<SearchResult, "snippet" | "snippetField" | "highlights"> => {
    const title = row.title ?? "";
    const candidates = fields.map(field => {
      let text = (row[field] ?? "").trim();
      if (field === "body") {
        const firstBreak = text.indexOf("\n");
        const firstLine = firstBreak < 0 ? text : text.slice(0, firstBreak);
        if (fold(firstLine.trim()) === fold(title.trim())) text = firstBreak < 0 ? "" : text.slice(firstBreak + 1).trimStart();
      }
      return { field, text, folded: fold(text) };
    });

    // Prefer a whole phrase in any field to an incidental word elsewhere.
    for (const pattern of new Set([phrase, words, tagFilter])) {
      if (!pattern) continue;
      for (const { field, text, folded } of candidates) {
        if (pattern === tagFilter && field !== "tags") continue;
        const match = pattern.exec(folded);
        if (!match) continue;
        const range = originalRange(text, folded, match.index, match.index + match[0].length);
        const snippet = field === "title" ? title : passage(text, range);
        return {
          snippet,
          snippetField: field,
          highlights: {
            title: field === "title" ? highlightRanges(title, pattern) : [],
            snippet: field === "title" ? [] : highlightRanges(snippet, pattern),
          },
        };
      }
    }
    return { snippet: "", highlights: { title: [], snippet: [] } };
  };
}
