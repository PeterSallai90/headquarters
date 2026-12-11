const PROJECT_PAGE_RE = /^\/projects\/[A-Za-z0-9_-]{1,100}$/;

/** Paths that are screens of the page (served with index.html). Everything else is not. */
export function isPagePath(path: string): boolean {
  return path === "/" || PROJECT_PAGE_RE.test(path);
}
