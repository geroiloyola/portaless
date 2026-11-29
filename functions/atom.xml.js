// Dynamic Atom 1.0 feed endpoint: GET /atom.xml
import { serveDynamicFeed } from "./_shared/feed-runtime.js";

export async function onRequestGet(context) {
  return serveDynamicFeed(context, "atom");
}
