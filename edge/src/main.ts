import { createApp } from "./app.js";
import { BrowserSessions, listenForBrowserTickets } from "./browser-sessions.js";

const port = readPort(process.env.PORT ?? "8080", "PORT");
const browserPort = process.env.NAGARE_BROWSER_PORT;
const browserSessions = browserPort === undefined ? undefined : new BrowserSessions(
  readPort(browserPort, "NAGARE_BROWSER_PORT"),
  readOwnerToken(),
);
const ticketListener = browserSessions === undefined ? undefined : await listenForBrowserTickets(
  "/run/nagare/local-session.sock",
  browserSessions,
);
const { app, close } = createApp({
  apiOrigin: process.env.NAGARE_API_ORIGIN ?? "http://api:8080",
  webRoot: process.env.NAGARE_WEB_ROOT ?? "/app/web",
  ...(browserSessions === undefined ? {} : { browserSessions }),
});

const listener = app.listen(port, "0.0.0.0", () => {
  process.stderr.write(`Nagare edge listening on port ${port}\n`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    ticketListener?.close();
    void close().finally(() => listener.close(() => process.exit(0)));
  });
}

function readPort(value: string, name: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`${name} must be between 1 and 65535`);
  return port;
}

function readOwnerToken(): string {
  const token = process.env.NAGARE_OWNER_TOKEN;
  if (!token) throw new Error("NAGARE_OWNER_TOKEN is required with NAGARE_BROWSER_PORT");
  return token;
}
