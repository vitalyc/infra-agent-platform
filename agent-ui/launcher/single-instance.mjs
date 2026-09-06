/**
 * Exit if another launcher process already owns this named pipe.
 * Startup shortcut + leftover ONLOGON task used to start poll-open / session-tasks twice.
 */
import net from "node:net";

export function claimSingleInstance(pipeName) {
  if (process.platform !== "win32") return Promise.resolve(true);
  const path = `\\\\.\\pipe\\${pipeName}`;
  return new Promise((resolve) => {
    const server = net.createServer(() => {});
    server.on("error", () => {
      // eslint-disable-next-line no-console
      console.log(`[agent-ui-launcher] already running (${pipeName}), exiting`);
      process.exit(0);
    });
    server.listen(path, () => resolve(true));
  });
}
