import { type MouseEvent, type ReactNode, useSyncExternalStore } from "react";

export type Route =
  | { page: "list" }
  | { page: "decisions" }
  | { page: "settings" }
  | { page: "restore" }
  | { page: "messages" }
  | { page: "thread"; id: string }
  | { page: "project"; id: string }
  | { page: "files"; id: string }
  | { page: "pull"; id: string; number: number }
  | { page: "not-found" };

export function matchRoute(pathname: string): Route {
  if (pathname === "/") return { page: "list" };
  if (pathname === "/decisions") return { page: "decisions" };
  if (pathname === "/settings") return { page: "settings" };
  if (pathname === "/restore") return { page: "restore" };
  if (pathname === "/messages") return { page: "messages" };
  const tm = /^\/messages\/([A-Za-z0-9_-]{1,100})$/.exec(pathname);
  if (tm?.[1]) return { page: "thread", id: tm[1] };
  const m = /^\/projects\/([^/]+)$/.exec(pathname);
  if (m?.[1]) {
    try {
      return { page: "project", id: decodeURIComponent(m[1]) };
    } catch {
      return { page: "not-found" };
    }
  }
  const fm = /^\/projects\/([A-Za-z0-9_-]{1,100})\/files$/.exec(pathname);
  if (fm?.[1]) {
    try {
      return { page: "files", id: decodeURIComponent(fm[1]) };
    } catch {
      return { page: "not-found" };
    }
  }
  const pr = /^\/projects\/([^/]+)\/pulls\/([1-9][0-9]{0,8})$/.exec(pathname);
  if (pr?.[1] && pr[2]) {
    try {
      return { page: "pull", id: decodeURIComponent(pr[1]), number: Number(pr[2]) };
    } catch {
      return { page: "not-found" };
    }
  }
  return { page: "not-found" };
}

const NAVIGATE = "hq:navigate";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange);
  window.addEventListener(NAVIGATE, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(NAVIGATE, onChange);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export function useSearch(): string {
  return useSyncExternalStore(subscribe, () => window.location.search);
}

export function navigate(to: string): void {
  history.pushState({}, "", to);
  window.dispatchEvent(new Event(NAVIGATE));
}

export function Link({ to, children }: { to: string; children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={onClick}>
      {children}
    </a>
  );
}
