import { createApp } from "./app.js";

const port = readPort(process.env.PORT);
const { app, close } = createApp({
  apiOrigin: process.env.NAGARE_API_ORIGIN ?? "http://api:8080",
  agentToken: requiredEnvironment("NAGARE_AGENT_TOKEN"),
  webRoot: process.env.NAGARE_WEB_ROOT ?? "/app/web",
});

const listener = app.listen(port, "0.0.0.0", () => {
  process.stderr.write(`Nagare edge listening on port ${port}\n`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    listener.close(() => {
      void close().finally(() => process.exit(0));
    });
  });
}

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
}

function readPort(value: string | undefined): number {
  if (value === undefined) return 8080;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be between 1 and 65535");
  return port;
}
