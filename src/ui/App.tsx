import { Component, type ReactNode, useEffect, useState } from "react";
import { isValidVersion } from "../shared/version.ts";
import Decisions from "./Decisions.tsx";
import Messages from "./Messages.tsx";
import MessageThread from "./MessageThread.tsx";
import ProjectFiles from "./ProjectFiles.tsx";
import ProjectHome from "./ProjectHome.tsx";
import ProjectList from "./ProjectList.tsx";
import PullDetail from "./PullDetail.tsx";
import Restore from "./Restore.tsx";
import { Link, matchRoute, usePath } from "./router.tsx";
import Settings from "./Settings.tsx";

/** Keeps the footer and the menu alive when one page fails to draw. */
class PageGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p>This page could not be shown.</p> : this.props.children;
  }
}

function VersionFooter() {
  const [version, setVersion] = useState("unknown");
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const r = await fetch("/api/version");
        const j: unknown = r.ok ? await r.json() : null;
        const v = typeof j === "object" && j !== null ? (j as { version?: unknown }).version : undefined;
        if (live && isValidVersion(v)) setVersion(v);
      } catch {
        // stays "unknown"
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return (
    <footer
      style={{
        position: "fixed",
        right: "0.5rem",
        bottom: "0.5rem",
        zIndex: 1000,
        maxWidth: "calc(100vw - 1rem)",
        boxSizing: "border-box",
        padding: "0.2rem 0.6rem",
        fontSize: "0.8rem",
        background: "rgba(255, 255, 255, 0.92)",
        color: "#444",
        border: "1px solid #ccc",
        borderRadius: "0.5rem",
        overflow: "hidden",
        whiteSpace: "nowrap",
        textOverflow: "ellipsis",
      }}
    >
      Version {version}
    </footer>
  );
}

export default function App() {
  const path = usePath();
  const route = matchRoute(path);
  return (
    <main style={{ paddingBottom: "3rem" }}>
      <h1>Headquarters</h1>
      <p>Your place to manage your AI-team projects.</p>
      <nav>
        <Link to="/decisions">Decisions</Link> <Link to="/restore">Restore</Link> <Link to="/settings">Settings</Link>{" "}
        <Link to="/messages">Messages</Link>
      </nav>
      <PageGuard key={path}>
        {route.page === "decisions" && <Decisions />}
        {route.page === "settings" && <Settings />}
        {route.page === "restore" && <Restore />}
        {route.page === "messages" && <Messages />}
        {route.page === "thread" && <MessageThread id={route.id} />}
        {route.page === "list" && <ProjectList />}
        {route.page === "project" && <ProjectHome id={route.id} />}
        {route.page === "files" && <ProjectFiles id={route.id} />}
        {route.page === "pull" && <PullDetail projectId={route.id} number={route.number} />}
        {route.page === "not-found" && (
          <div>
            <p>Page not found</p>
            <Link to="/">Back to all projects</Link>
          </div>
        )}
      </PageGuard>
      <VersionFooter />
    </main>
  );
}
