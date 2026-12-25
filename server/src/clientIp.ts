import type { IncomingMessage } from "node:http";
import proxyaddr from "proxy-addr";
import { normalizeIp } from "./rateLimit";

/** Resolve HTTP and Socket.IO client addresses with the same explicit proxy trust list. */
export function createClientIpResolver(trustedProxies: readonly string[]): (request: IncomingMessage) => string {
  const trust = proxyaddr.compile([...trustedProxies]);
  return (request) => normalizeIp(proxyaddr(request, trust));
}
