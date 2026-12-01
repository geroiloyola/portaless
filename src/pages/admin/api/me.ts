// GitHub Pages fallback; functions/admin/api/me.js replaces it on a node.
export function GET() {
  return new Response(JSON.stringify({ mode: "github-direct" }), {
    headers: { "content-type": "application/json" },
  });
}
