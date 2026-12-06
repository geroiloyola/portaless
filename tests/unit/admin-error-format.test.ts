import { describe, expect, it } from "vitest";
import { CONFIG_ERROR_GUIDANCE } from "../../functions/_shared/config-errors.js";
import {
  NETWORK_ERROR_MESSAGE,
  extractAdminError,
  parseAdminErrorResponse,
  renderAdminErrorAlert,
  renderGitHubPublishBanner,
} from "../../src/lib/admin/error-format";

interface FakeNode {
  tagName: string;
  className: string;
  textContent: string;
  href?: string;
  target?: string;
  rel?: string;
  hidden: boolean;
  attrs: Record<string, string>;
  classes: Set<string>;
  childNodes: FakeNode[];
  ownerDocument: { createElement(tag: string): FakeNode };
  setAttribute(name: string, value: string): void;
  appendChild(child: FakeNode): FakeNode;
  replaceChildren(...nodes: FakeNode[]): void;
  classList: { add(cls: string): void };
}

function createFakeElement(tag = "div"): FakeNode {
  const doc = {
    createElement(name: string): FakeNode {
      return make(name);
    },
  };
  function make(name: string): FakeNode {
    const node: FakeNode = {
      tagName: name.toUpperCase(),
      className: "",
      textContent: "",
      hidden: false,
      attrs: {},
      classes: new Set<string>(),
      childNodes: [],
      ownerDocument: doc,
      setAttribute(k, v) {
        node.attrs[k] = v;
      },
      appendChild(child) {
        node.childNodes.push(child);
        return child;
      },
      replaceChildren(...nodes) {
        node.childNodes = [...nodes];
      },
      classList: {
        add(cls: string) {
          node.classes.add(cls);
        },
      },
    };
    return node;
  }
  return make(tag);
}

describe("admin error formatting & GitHub publish banner (v1.1.0)", () => {
  it("extracts message + hint from backend config error payloads without leaking secrets", () => {
    const sample = {
      error: "webhook_secret_key_not_configured",
      ...CONFIG_ERROR_GUIDANCE.webhook_secret_key_not_configured,
    };
    const parsed = extractAdminError(sample, 501);
    expect(parsed.code).toBe("webhook_secret_key_not_configured");
    expect(parsed.message).toBe(CONFIG_ERROR_GUIDANCE.webhook_secret_key_not_configured.message);
    expect(parsed.hint).toBe(CONFIG_ERROR_GUIDANCE.webhook_secret_key_not_configured.hint);
    expect(parsed.hint).toContain("PORTALESS_WEBHOOK_SECRET_KEY");
  });

  it("handles error-code-only payloads cleanly", () => {
    const known = extractAdminError({ error: "unauthorized" }, 401);
    expect(known.code).toBe("unauthorized");
    expect(known.message).toContain("session expired");
    expect(known.hint).toBeNull();

    const custom = extractAdminError({ error: "custom_code" }, 400);
    expect(custom.code).toBe("custom_code");
    expect(custom.message).toBe("Request failed (custom_code).");
    expect(custom.hint).toBeNull();
  });

  it("returns a plain-language network fallback on fetch failures", () => {
    const err = extractAdminError(new TypeError("Failed to fetch"));
    expect(err.code).toBe("network_error");
    expect(err.message).toBe(NETWORK_ERROR_MESSAGE);
    expect(err.hint).toBeNull();
  });

  it("parses JSON Response payloads via parseAdminErrorResponse", async () => {
    const res = new Response(
      JSON.stringify({
        error: "not_configured",
        ...CONFIG_ERROR_GUIDANCE.not_configured,
      }),
      { status: 501, headers: { "content-type": "application/json" } }
    );
    const parsed = await parseAdminErrorResponse(res);
    expect(parsed.code).toBe("not_configured");
    expect(parsed.message).toContain("connected database");
    expect(parsed.hint).toContain("PORTALESS_SQLITE_PATH");
  });

  it("renders accessible role=alert blocks with message and hint via safe DOM APIs", () => {
    const container = createFakeElement("div");
    renderAdminErrorAlert(container as unknown as HTMLElement, {
      code: "not_configured",
      message: "This feature requires a connected database.",
      hint: "Add PORTALESS_SQLITE_PATH=./portaless.db to your .env file.",
    });
    expect(container.attrs.role).toBe("alert");
    expect(container.hidden).toBe(false);
    expect(container.childNodes).toHaveLength(2);
    expect(container.childNodes[0].textContent).toBe("This feature requires a connected database.");
    expect(container.childNodes[1].textContent).toContain("PORTALESS_SQLITE_PATH");
  });

  it("renders GitHub Direct publish banner with safe external links", () => {
    const container = createFakeElement("div");
    renderGitHubPublishBanner(container as unknown as HTMLElement, {
      liveUrl: "/blog/hello",
      repo: "demo/portaless",
      filePath: "src/config/site-skin.json",
    });
    expect(container.attrs.role).toBe("status");
    expect(container.hidden).toBe(false);
    expect(container.childNodes[0].textContent).toContain(
      "Saved to GitHub (src/config/site-skin.json). Your live site updates automatically in about 1 minute."
    );
    const linksWrap = container.childNodes[1];
    expect(linksWrap.childNodes).toHaveLength(2);
    expect(linksWrap.childNodes[0].href).toBe("/blog/hello");
    expect(linksWrap.childNodes[0].rel).toBe("noopener noreferrer");
    expect(linksWrap.childNodes[0].target).toBe("_blank");
    expect(linksWrap.childNodes[0].textContent).toBe("View live page");
    expect(linksWrap.childNodes[1].href).toBe("https://github.com/demo/portaless/actions");
    expect(linksWrap.childNodes[1].rel).toBe("noopener noreferrer");
    expect(linksWrap.childNodes[1].target).toBe("_blank");
    expect(linksWrap.childNodes[1].textContent).toBe("Watch publish progress on GitHub Actions");
  });
});
