// A static asset and the authenticated node API share this URL. One probe,
// no intentional 404s and no assumption that a network failure grants access.
let mode: Promise<Record<string, unknown> | null> | undefined;
export function adminRuntime() {
  return mode ??= fetch(`${import.meta.env.BASE_URL}admin/api/me`, { credentials: "same-origin" })
    .then((res) => res.ok ? res.json() : null).catch(() => null);
}
