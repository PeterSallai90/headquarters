/** A GitHub link is shown only when it is https on github.com. */
export function safeGithubUrl(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "github.com" ? url : undefined;
  } catch {
    return undefined;
  }
}
