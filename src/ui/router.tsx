import { type MouseEvent, type ReactNode, useSyncExternalStore } from "react";

export type Route = { page: "list" } | { page: "project"; id: string } | { page: "not-found" };

export function matchRoute(pathname: string): Route {
  if (pathname === "/") return { page: "list" };
  const m = /^\/projects\/([^/]+)$/.exec(pathname);
  if (m?.[1]) {
    try {
      return { page: "project", id: decodeURIComponent(m[1]) };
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
