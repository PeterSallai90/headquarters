// The parent issue field of the new-issue form (#66) and its line on the confirmation screen.
// Epic titles come from GitHub: they are shown as text only (React text, never markup).
import { useEffect, useState } from "react";
import type { EpicOption, EpicSearchAnswer, EpicsPart } from "../shared/api.ts";

const FILTER_FROM = 20;
const SEARCH_DELAY_MS = 300;
const SEARCH_MIN_CHARS = 2;
const NO_EPICS: EpicsPart = { state: "ok", more: false, epics: [] };
const SEARCH_ERROR = "The search did not work. The loaded list is still there.";

/** The parent number that is sent: only when the epics loaded, there are some, and one is chosen. */
export function parentNumber(part: EpicsPart | undefined, parent: string): number | null {
  const p = part ?? NO_EPICS;
  if (p.state !== "ok" || p.epics.length === 0 || parent === "") return null;
  return Number(parent);
}

/** The parent that is still valid after the lists were read again. */
export function clampParent(part: EpicsPart | undefined, parent: string): string {
  const p = part ?? NO_EPICS;
  if (p.state !== "ok" || parent === "") return "";
  return p.more || p.epics.some((e) => String(e.number) === parent) ? parent : "";
}

/** What the confirmation screen says about the parent. */
export function parentLine(part: EpicsPart | undefined, parent: string, title: string): string {
  const p = part ?? NO_EPICS;
  if (p.state !== "ok") return "Parent skipped: could not load";
  if (p.epics.length === 0) return "Parent skipped: no epics";
  return parent === "" ? "Parent: none" : `Parent: #${parent} ${title}`;
}

const matches = (e: EpicOption, text: string): boolean => {
  const t = text.trim().toLowerCase();
  return t === "" || String(e.number).includes(t) || e.title.toLowerCase().includes(t);
};

export default function ParentField({
  uid,
  projectId,
  epics,
  parent,
  parentTitle,
  onParent,
}: {
  uid: string;
  projectId: string;
  epics: EpicsPart | undefined;
  parent: string;
  parentTitle: string;
  onParent: (value: string, title: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [hits, setHits] = useState<EpicOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [moreMatches, setMoreMatches] = useState(false);
  const [searchError, setSearchError] = useState("");
  const part = epics ?? NO_EPICS;
  const searchable = part.state === "ok" && part.more;

  useEffect(() => {
    const text = filter.trim();
    setSearchError("");
    setMoreMatches(false);
    if (!searchable || text.length < SEARCH_MIN_CHARS) {
      setSearching(false);
      return;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true);
      fetch(`/api/projects/${encodeURIComponent(projectId)}/epics?q=${encodeURIComponent(text)}`, {
        signal: ctl.signal,
        cache: "no-store",
      })
        .then(async (res) => {
          const body = (await res.json()) as EpicSearchAnswer;
          if (ctl.signal.aborted) return;
          setSearching(false);
          if (body.ok) {
            setHits((old) => {
              const seen = new Set(old.map((e) => e.number));
              return [...old, ...body.epics.filter((e) => !seen.has(e.number))];
            });
            setMoreMatches(body.more);
          } else {
            setSearchError(typeof body.message === "string" ? body.message : SEARCH_ERROR);
          }
        })
        .catch(() => {
          if (ctl.signal.aborted) return;
          setSearching(false);
          setSearchError(SEARCH_ERROR);
        });
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [filter, searchable, projectId]);

  if (part.state !== "ok") {
    return <p>Parent issue could not load: {part.message} The issue can still be created without it.</p>;
  }
  if (part.epics.length === 0) return null;

  const all = [...part.epics, ...hits.filter((h) => !part.epics.some((e) => e.number === h.number))];
  const shown = all.filter((e) => matches(e, filter));
  if (parent !== "" && !shown.some((e) => String(e.number) === parent)) {
    shown.push(all.find((e) => String(e.number) === parent) ?? { number: Number(parent), title: parentTitle });
  }
  const showFilter = part.more || part.epics.length > FILTER_FROM;
  return (
    <>
      {showFilter && (
        <p>
          <label htmlFor={`${uid}-epic-filter`}>Filter epics</label>{" "}
          <input id={`${uid}-epic-filter`} value={filter} onChange={(e) => setFilter(e.target.value)} />
          {searching && <> Searching...</>}
          {moreMatches && <> Only the first 50 matches are shown.</>}
          {searchError && <> {searchError}</>}
        </p>
      )}
      <p>
        <label htmlFor={`${uid}-parent`}>Parent issue</label>{" "}
        <select
          id={`${uid}-parent`}
          value={parent}
          onChange={(e) => {
            const found = all.find((x) => String(x.number) === e.target.value);
            onParent(e.target.value, found?.title ?? "");
          }}
        >
          <option value="">none</option>
          {shown.map((e) => (
            <option key={e.number} value={String(e.number)}>
              #{e.number} {e.title}
            </option>
          ))}
        </select>
        {part.more && !showFilter && <> Only the first 100 epics are listed.</>}
      </p>
    </>
  );
}
