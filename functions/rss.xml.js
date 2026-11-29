// Dynamic RSS 2.0 feed endpoint: GET /rss.xml
import { serveDynamicFeed } from "./_shared/feed-runtime.js";

export async function onRequestGet(context) {
  return serveDynamicFeed(context, "rss");
}
