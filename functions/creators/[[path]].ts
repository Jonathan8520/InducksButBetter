import { lookup, page, segments, type Ctx } from "../_lib/og";

/** /creators/:code — son métier, son pays, ses dates. */
export async function onRequestGet(ctx: Ctx): Promise<Response> {
  const code = segments(ctx).join("/");
  return page(ctx, code ? await lookup(ctx, "a", code) : undefined);
}
