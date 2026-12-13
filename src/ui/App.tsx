import Decisions from "./Decisions.tsx";
import ProjectFiles from "./ProjectFiles.tsx";
import ProjectHome from "./ProjectHome.tsx";
import ProjectList from "./ProjectList.tsx";
import PullDetail from "./PullDetail.tsx";
import Restore from "./Restore.tsx";
import { Link, matchRoute, usePath } from "./router.tsx";
import Settings from "./Settings.tsx";

export default function App() {
  const route = matchRoute(usePath());
  return (
    <main>
      <h1>Headquarters</h1>
      <p>Your place to manage your AI-team projects.</p>
      <nav>
        <Link to="/decisions">Decisions</Link> <Link to="/restore">Restore</Link> <Link to="/settings">Settings</Link>
      </nav>
      {route.page === "decisions" && <Decisions />}
      {route.page === "settings" && <Settings />}
      {route.page === "restore" && <Restore />}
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
    </main>
  );
}
