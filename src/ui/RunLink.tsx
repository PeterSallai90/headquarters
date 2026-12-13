import { useEffect, useState } from "react";
import type { LinkCheck } from "../shared/api.ts";
import { isLinkCheck, linkStatusText, shortAddress, webAddress } from "../shared/run-rules.ts";
import OpenLink from "./OpenLink.tsx";

type Status = { state: "checking" } | { state: "unavailable" } | { state: "done"; check: LinkCheck };

/** The link to the project's current version and, a moment later, whether the address answers. */
export default function RunLink({ projectId, url }: { projectId: string; url: string }) {
  const valid = webAddress(url) !== null;
  const [status, setStatus] = useState<Status>({ state: "checking" });

  // The link is shown at once; the check is advice and never blocks it.
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    setStatus({ state: "checking" });
    fetch(`/api/projects/${encodeURIComponent(projectId)}/run/link-check`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        const body = (await res.json()) as { ok?: unknown; check?: unknown };
        if (!res.ok || body.ok !== true || !isLinkCheck(body.check)) return setStatus({ state: "unavailable" });
        setStatus({ state: "done", check: body.check });
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus({ state: "unavailable" });
      });
    return () => controller.abort();
  }, [projectId, valid]);

  if (!valid) return <OpenLink href={url} label="Open current version" />;
  return (
    <div>
      <p>
        <OpenLink href={url} label="Open current version" /> <span title={url}>{shortAddress(url)}</span>
      </p>
      <p>
        {status.state === "checking" && "Checking the link…"}
        {status.state === "unavailable" && "The link could not be checked."}
        {status.state === "done" && linkStatusText(status.check)}
      </p>
    </div>
  );
}
