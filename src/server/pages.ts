const PROJECT_PAGE_RE = /^\/projects\/[A-Za-z0-9_-]{1,100}$/;
const FILES_PAGE_RE = /^\/projects\/[A-Za-z0-9_-]{1,100}\/files$/;
const PULL_PAGE_RE = /^\/projects\/[A-Za-z0-9_-]{1,100}\/pulls\/[1-9][0-9]{0,8}$/;

const THREAD_PAGE_RE = /^\/messages\/[A-Za-z0-9_-]{1,100}$/;

/** Paths that are screens of the page (served with index.html). Keep in step with matchRoute in src/ui/router.tsx. */
export function isPagePath(path: string): boolean {
  return (
    path === "/" ||
    path === "/decisions" ||
    path === "/settings" ||
    path === "/restore" ||
    path === "/messages" ||
    THREAD_PAGE_RE.test(path) ||
    PROJECT_PAGE_RE.test(path) ||
    FILES_PAGE_RE.test(path) ||
    PULL_PAGE_RE.test(path)
  );
}
