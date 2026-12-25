declare module "proxy-addr" {
  import type { IncomingMessage } from "node:http";

  type Trust = (address: string, index: number) => boolean;

  function proxyaddr(request: IncomingMessage, trust: Trust): string;

  namespace proxyaddr {
    function compile(addresses: string | string[]): Trust;
  }

  export = proxyaddr;
}
