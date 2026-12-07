import { readFile } from "node:fs/promises";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { getNovoBrand } from "@/lib/novoInstance";

export const dynamic = "force-dynamic";
export const metadata = { title: "Page code migration preview", robots: { index: false, follow: false } };

type Row = { id: string; oldTitle: string; subject: string; code: string; current: string; source: string;
  protection: string; method: string; issues: string[]; number: number; tail: string };
type Book = { id: string; name: string; active: boolean; activity: string; prefix: string; notes: string[];
  prodHigh: number; rows: Row[]; review: number; dup: number };
type Preview = { asOf: string; books: Book[] };

const base = "/admin/page-code-preview";
const modes = { all: "All pages", issues: "Needs review", duplicates: "Duplicate page codes", older: "Older series" } as const;
type Mode = keyof typeof modes;
function pageUrl(id: string, view: Mode, page = 1) {
  return base + "?" + new URLSearchParams({ notebook: id, view, page: String(page) });
}
const link = "text-sky-800 underline decoration-slate-300 underline-offset-2 hover:decoration-current";
const cell = "border-b border-slate-200 px-3 py-2 align-top";
function ColumnHead({ labels }: { labels: string[] }) {
  return <thead className="bg-slate-100"><tr>{labels.map(x => <th scope="col" className={cell} key={x}>{x}</th>)}</tr></thead>;
}

export default async function Page({searchParams}: {searchParams: Promise<Record<string, string | string[] | undefined>>}) {
  if (getNovoBrand().instance !== "dev" || (await currentUser())?.role !== "admin") notFound();
  let file: string;
  try {
    file = await readFile("/app-data/admin-page-code-preview/review.json", "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") notFound();
    throw error;
  }
  const {asOf, books} = JSON.parse(file) as Preview;
  const query = await searchParams;
  const book = books.find(b => b.id === query.notebook);
  if (query.notebook && !book) notFound();
  const view: Mode = typeof query.view === "string" && Object.hasOwn(modes,query.view) ? query.view as Mode : "all";
  const rows = (book?.rows ?? []).filter(r => view === "all" || (view === "issues" && r.issues.length) ||
    (view === "duplicates" && r.issues.includes("Duplicate page code")) || (view === "older" && r.method === "Renumber older series"))
    .sort((a,b) => a.number-b.number || a.tail.localeCompare(b.tail,"en",{numeric:true}) || a.id.localeCompare(b.id));
  const pages = Math.max(1,Math.ceil(rows.length/75));
  const current = Math.max(1,Math.min(pages,parseInt(String(query.page),10) || 1));
  const time = new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"short",timeZone:"America/New_York"}).format(new Date(asOf));
  return <main className="h-dvh overflow-y-auto bg-white text-slate-900"><div className="mx-auto max-w-7xl space-y-4 p-5 md:p-8">
    <nav className="flex gap-5"><a className={link} href="/">Novo Dev</a>{book && <a className={link} href={base}>All notebooks</a>}</nav>
    <h1 className="text-2xl font-semibold">{book ? book.name : "Page code migration preview"}</h1>
    <p className="text-slate-600">Read-only preview from {time} Eastern. Page links open the current Dev note.</p>
    {book ? <>
      <p>{book.rows.length} pages. {book.review} to review. {book.prefix ? "Proposed prefix " + book.prefix + "." : "Proposed page codes use numbers without a prefix."}</p>
      {book.notes.map(text => <p key={text}>{text}.</p>)}
      {book.name === "Fibrosis" && <p>The main series in production reaches {book.prodHigh}. Heart and Liver experiments get separate blocks above that number. Lettered follow-ups keep their letter.</p>}
      <nav aria-label="Filter pages" className="flex flex-wrap gap-4">{(Object.keys(modes) as Mode[]).map(m => <a key={m} className={m === view ? "font-semibold text-slate-900" : link} href={pageUrl(book.id,m)} aria-current={m === view ? "page" : undefined}>{modes[m]}</a>)}</nav>
      {rows.length ? <div role="region" aria-label="Page code proposals" tabIndex={0} className="overflow-x-auto"><table className="w-full min-w-[58rem] text-left text-sm">
        <caption className="sr-only">Proposed page codes in {book.name}</caption>
        <ColumnHead labels={["Existing title or identifier","Proposed page code","Proposed title","Review"]}/>
        <tbody>{rows.slice((current-1)*75,current*75).map(r => <tr key={r.id}><td className={cell+" w-1/3"}><a className={link} href={"/?page="+r.id} target="_blank" rel="noreferrer">{r.oldTitle || r.current || "Untitled"}</a>{r.current && <div className="text-xs text-slate-600">Current page code {r.current}</div>}</td>
          <td className={cell+" whitespace-nowrap font-medium"}>{r.code}</td>
          <td className={cell+" w-1/3"}>{r.subject || <span className="italic text-slate-500">No descriptive title</span>}</td>
          <td className={cell}>{r.issues.length ? r.issues.join(". ") : r.method}{r.protection !== "Editable" && <div className="text-xs text-slate-600">{r.protection} original preserved</div>}</td></tr>)}</tbody></table></div> : <p>No pages match this filter.</p>}
      {pages>1 && <nav className="flex gap-4" aria-label="Result pages">{current>1 && <a className={link} href={pageUrl(book.id,view,current-1)}>Previous</a>}<span>Page {current} of {pages}</span>{current<pages && <a className={link} href={pageUrl(book.id,view,current+1)}>Next</a>}</nav>}
    </> : <>
      <p>{books.length} notebooks and {books.reduce((sum,b)=>sum+b.rows.length,0).toLocaleString("en-US")} pages. Active notebooks have logged content work in production during 2026.</p>
      <div role="region" aria-label="Notebook index" tabIndex={0} className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Notebook review order</caption>
        <ColumnHead labels={["Notebook","2026 activity","Proposed prefix","Pages","To review","Duplicate page codes"]}/>
        <tbody>{books.map(b => <tr key={b.id}><th scope="row" className={cell}><a className={link} href={pageUrl(b.id,"all")}>{b.name}</a></th><td className={cell}>{b.active ? "Active" : b.activity}</td>
          <td className={cell}>{b.prefix || "Numbers only"}</td><td className={cell}>{b.rows.length}</td><td className={cell}><a className={link} href={pageUrl(b.id,"issues")}>{b.review}</a></td><td className={cell}><a className={link} href={pageUrl(b.id,"duplicates")}>{b.dup}</a></td></tr>)}</tbody></table></div>
    </>}
  </div></main>;
}
