import { lookup, page, segments, type Ctx } from "../_lib/og";

/** /characters/:code — nom français, année de la première apparition. */
export async function onRequestGet(ctx: Ctx): Promise<Response> {
  const code = segments(ctx).join("/");
  return page(ctx, code ? await lookup(ctx, "h", code) : undefined);
}
