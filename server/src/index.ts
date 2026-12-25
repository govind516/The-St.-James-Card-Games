import { createApp } from "./bootstrap";
import { logger } from "./logger";

async function main(): Promise<void> {
  const app = await createApp();
  await app.start();
  await new Promise<void>((resolve, reject) => {
    app.httpServer.once("error", reject);
    app.httpServer.listen(app.config.port, app.config.host, () => {
      app.httpServer.off("error", reject);
      resolve();
    });
  });
  logger.info("St. James Card Room server listening", {
    port: app.config.port,
    host: app.config.host,
    store: app.store.kind,
    repository: app.repo.kind,
    auditDir: app.config.auditLogDir,
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("shutting down", { signal });
    void app
      .close()
      .catch((err) => logger.warn("shutdown error", { error: String(err) }))
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.error("fatal startup error", { error: err instanceof Error ? (err.stack ?? err.message) : String(err) });
  process.exit(1);
});
