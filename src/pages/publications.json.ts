// Static hosts have no node-authored publications; avoid a failed network probe.
export function GET() {
  return new Response(JSON.stringify({ publications: [] }), { headers: { "content-type": "application/json" } });
}
