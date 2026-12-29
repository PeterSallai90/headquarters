import type http from "node:http";
import path from "node:path";
import type { MiddlewareHandler } from "hono";
import { createApp } from "./app.ts";
import { createBackupLog } from "./backup/backup-log.ts";
import { createAutoBackupScheduler } from "./backup/scheduler.ts";
import { createBackupService } from "./backup/service.ts";
import {
  BACKUP_LOG_FILE,
  REGISTRY_FILE,
  RESTORE_LOG_FILE,
  ROOT,
  readPort,
  SETTINGS_FILE,
  UI_DIST,
  WRITE_LOG_FILE,
} from "./config.ts";
import { createDiscoverService } from "./discover/service.ts";
import { StartupError } from "./errors.ts";
import { createFolderDialog } from "./folder-dialog.ts";
import { createGhRunner } from "./github/gh.ts";
import { listen } from "./listen.ts";
import { createMessagesService } from "./messages/service.ts";
import { storePath } from "./messages/store-read.ts";
import { createRegistry, toStatus } from "./registry.ts";
import { createRegistryWriter } from "./registry-writer.ts";
import { createRestoreLog } from "./restore/restore-log.ts";
import { createRestoreService } from "./restore/service.ts";
import { createRunManager } from "./run/manager.ts";
import { installShutdown } from "./run/shutdown.ts";
import { createSettingsStore } from "./settings.ts";
import { assertBuilt, productionUi } from "./static.ts";
import { loadHiddenCheck } from "./win-attributes.ts";
import { createWriteLog } from "./writes/write-log.ts";

async function start(): Promise<void> {
  const dev = process.argv.includes("--dev");
  if (!dev) assertBuilt(UI_DIST);
  const wanted = readPort(process.env);
  let port = wanted;
  let ui: MiddlewareHandler = async (_c, next) => next();
  let closeUi: () => Promise<void> = async () => {};
  if (!dev) ui = productionUi(UI_DIST);
  const registry = createRegistry(REGISTRY_FILE);
  const status = toStatus(await registry.reload());
  const folderDialog = createFolderDialog();
  const settings = createSettingsStore(SETTINGS_FILE);
  const git = createGhRunner({ command: "git" });
  // The backup and the restore share one lock: each asks the other whether it is running.
  let restore: ReturnType<typeof createRestoreService> | undefined;
  const backup = createBackupService({
    registry,
    settings,
    git,
    log: createBackupLog(BACKUP_LOG_FILE),
    now: () => new Date(),
    repoRoot: ROOT,
    otherActive: () => restore?.isActive() ?? false,
  });
  restore = createRestoreService({
    registry,
    settings,
    git,
    log: createRestoreLog(RESTORE_LOG_FILE),
    now: () => new Date(),
    repoRoot: ROOT,
    backupActive: () => backup.isRunActive(),
  });
  // The scheduler starts after the server listens and runs only while it runs (ADR 0007 rule 18).
  const scheduler = createAutoBackupScheduler({ service: backup, settings, registry, now: () => new Date() });
  const runs = createRunManager();
  // #96: the project scan. It runs only when the owner clicks "Find projects"; nothing starts here.
  const discover = createDiscoverService({
    registry,
    settings,
    git,
    loadHidden: () => loadHiddenCheck(process.platform, "any"),
    writer: createRegistryWriter(REGISTRY_FILE, registry),
    now: () => new Date(),
    defaultFolder: path.dirname(ROOT),
  });
  const app = createApp({
    port: () => port,
    ui: (c, next) => ui(c, next),
    registry,
    gh: createGhRunner(),
    writeLog: createWriteLog(WRITE_LOG_FILE),
    settings,
    backup,
    restore,
    discover,
    scheduler,
    folderDialog,
    runs,
    messages: createMessagesService({ file: storePath, now: () => new Date() }),
    csp: !dev,
  });
  // Listen first, so a failed listen exits before Vite starts any watchers.
  const listening = await listen(app, wanted);
  port = listening.port;
  const server: http.Server = listening.server;
  if (dev) {
    const { createDevUi } = await import("./dev.ts");
    let devUi: Awaited<ReturnType<typeof createDevUi>>;
    try {
      devUi = await createDevUi(server);
    } catch (err) {
      console.error(
        `Headquarters could not start the page server: ${err instanceof Error ? err.message : String(err)}`,
      );
      server.close();
      server.closeAllConnections();
      process.exit(1);
    }
    ui = devUi.handler;
    closeUi = devUi.close;
  }
  // Registry problems are reported only after a successful listen, so a port error stays one line.
  if (status.ok) {
    console.log(status.message);
    for (const n of status.notices) console.log(n);
  } else {
    console.warn(status.message);
    for (const p of status.problems) console.warn(p);
  }
  console.log(`Headquarters is running at http://127.0.0.1:${port} (Ctrl+C to stop)`);
  scheduler.start();
  // ADR 0012 rule 9: closing Headquarters stops every command it started, then the server.
  installShutdown({
    runs,
    close: async () => {
      scheduler.stop();
      folderDialog.close();
      await closeUi().catch(() => {});
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  });
}

start().catch((err: unknown) => {
  if (err instanceof StartupError) console.error(err.message);
  else console.error(`Headquarters could not start: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
