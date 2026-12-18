// Zero-race loopback port helpers for LCode test suites (adapted from plugins a994412ab / #2596).
// Always binds explicit 127.0.0.1 to prevent wildcard :0 hijack races across parallel test workers.
import net from "node:net";

/** Allocates a currently free loopback port. Prefer listenFree() whenever the test owns the server. */
export async function freePort(host = "127.0.0.1") {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve(undefined));
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolve) => server.close(() => resolve(undefined)));
  return port;
}

/** Binds a test-owned server directly on host:0 so the kernel never hands the port to another listener first. */
export async function listenFree(server, host = "127.0.0.1") {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve(undefined));
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("listenFree requires a TCP server bound to an ephemeral port");
  }
  return address.port;
}

/** Starts an external service that requires an upfront port number, retrying EADDRINUSE across fresh loopback ports. */
export async function startOnFreePort(
  start,
  { attempts = 5, host = "127.0.0.1", taken = (error) => error?.code === "EADDRINUSE" } = {},
) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = await freePort(host);
    try {
      return { port, value: await start(port) };
    } catch (error) {
      if (!taken(error)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

/** Re-binds a specific recently released port, retrying transient EADDRINUSE without switching ports. */
export async function startOnPort(
  port,
  start,
  { attempts = 20, waitMs = 50, taken = (error) => error?.code === "EADDRINUSE" } = {},
) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return { port, value: await start(port) };
    } catch (error) {
      if (!taken(error)) throw error;
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  throw lastError;
}
