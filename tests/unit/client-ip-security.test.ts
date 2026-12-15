// SEC-10b / SEC-10c (v1.3.2): helper unico de IP del cliente y regresion de
// spoofing en el runtime Node.
//
// - getClientIp(request) prioriza x-portaless-client-ip (lo escribe el runtime
//   Node con la IP real del socket) sobre cf-connecting-ip y x-forwarded-for.
// - requestFromNode() (server/node-runtime.mjs) descarta los headers de IP que
//   manda el cliente y fija x-portaless-client-ip a la IP real resuelta.
import { describe, expect, it } from "vitest";
import { getClientIp, NODE_CLIENT_IP_HEADER } from "../../functions/_shared/client-ip.js";
import { CLIENT_IP_HEADER, requestFromNode } from "../../server/node-runtime.mjs";

function makeRequest(headers: Record<string, string>): Request {
  return new Request("https://site.example/api/webmention", { method: "POST", headers });
}

describe("SEC-10b: getClientIp prioriza el header interno del nodo", () => {
  it("x-portaless-client-ip gana sobre cf-connecting-ip y x-forwarded-for", () => {
    const request = makeRequest({
      [NODE_CLIENT_IP_HEADER]: "198.51.100.10",
      "cf-connecting-ip": "1.2.3.4",
      "x-forwarded-for": "5.6.7.8, 9.10.11.12",
    });
    expect(getClientIp(request)).toBe("198.51.100.10");
  });

  it("en Cloudflare usa cf-connecting-ip cuando no hay header interno", () => {
    const request = makeRequest({
      "cf-connecting-ip": "203.0.113.5",
      "x-forwarded-for": "1.2.3.4",
    });
    expect(getClientIp(request)).toBe("203.0.113.5");
  });

  it("sin headers de confianza cae al primer valor de x-forwarded-for", () => {
    const request = makeRequest({ "x-forwarded-for": "198.51.100.7, 10.0.0.1" });
    expect(getClientIp(request)).toBe("198.51.100.7");
  });

  it("x-forwarded-for con entradas vacías y espacios devuelve la primera entrada no vacía", () => {
    expect(getClientIp(makeRequest({ "x-forwarded-for": " , 203.0.113.9 " }))).toBe("203.0.113.9");
    expect(getClientIp(makeRequest({ "x-forwarded-for": " , , 198.51.100.7, 10.0.0.1" }))).toBe("198.51.100.7");
    expect(getClientIp(makeRequest({ "x-forwarded-for": "  ,  " }))).toBe("unknown");
  });

  it("sin ninguna IP devuelve 'unknown' (bucket unico) y tolera valores vacios", () => {
    expect(getClientIp(makeRequest({}))).toBe("unknown");
    expect(
      getClientIp(makeRequest({ [NODE_CLIENT_IP_HEADER]: "  ", "cf-connecting-ip": "", "x-forwarded-for": " , " }))
    ).toBe("unknown");
    expect(getClientIp(undefined)).toBe("unknown");
  });
});

describe("SEC-10c: el runtime Node descarta headers de IP falsificados", () => {
  it("un socket 198.51.100.10 con cf-connecting-ip y x-portaless-client-ip falsos termina con la IP real", () => {
    const fakeNodeRequest = {
      method: "GET",
      url: "/api/webmention",
      headers: {
        host: "site.example",
        "cf-connecting-ip": "1.2.3.4",
        "true-client-ip": "1.2.3.4",
        [CLIENT_IP_HEADER]: "5.6.7.8",
        "x-forwarded-for": "6.6.6.6",
      },
      socket: { remoteAddress: "198.51.100.10" },
    };

    const request = requestFromNode(fakeNodeRequest, [], {});
    expect(request.headers.get("cf-connecting-ip")).toBeNull();
    expect(request.headers.get("true-client-ip")).toBeNull();
    expect(request.headers.get(CLIENT_IP_HEADER)).toBe("198.51.100.10");
    // La cadena XFF se conserva para proxies confiables, pero no decide la IP.
    expect(request.headers.get("x-forwarded-for")).toBe("6.6.6.6");
  });

  it("con un proxy confiable la IP sale del primer salto no confiable de x-forwarded-for", () => {
    const fakeNodeRequest = {
      method: "GET",
      url: "/api/webmention",
      headers: {
        host: "site.example",
        "cf-connecting-ip": "1.2.3.4",
        [CLIENT_IP_HEADER]: "5.6.7.8",
        "x-forwarded-for": "6.6.6.6, 198.51.100.7",
      },
      socket: { remoteAddress: "10.0.0.1" },
    };

    const request = requestFromNode(fakeNodeRequest, ["10.0.0.1"], {});
    expect(request.headers.get(CLIENT_IP_HEADER)).toBe("198.51.100.7");
    expect(request.headers.get("cf-connecting-ip")).toBeNull();
  });
});
