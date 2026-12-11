import { useEffect, useState } from "react";
import type { RegistryStatus } from "../shared/api.ts";

type Load = { state: "loading" } | { state: "failed" } | { state: "done"; status: RegistryStatus };

export default function App() {
  const [load, setLoad] = useState<Load>({ state: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/registry", { signal: controller.signal })
      .then((res) => res.json() as Promise<RegistryStatus>)
      .then((status) => setLoad({ state: "done", status }))
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ state: "failed" });
      });
    return () => controller.abort();
  }, []);

  const lines = load.state === "done" ? [...load.status.problems, ...load.status.notices] : [];
  return (
    <main>
      <h1>Headquarters</h1>
      <p>Your place to manage your AI-team projects. Nothing to see here yet.</p>
      {load.state === "failed" && <div>Could not load the project list.</div>}
      {load.state === "done" && <div>{load.status.message}</div>}
      {lines.length > 0 && (
        <ul>
          {lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </main>
  );
}
