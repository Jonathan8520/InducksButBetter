import { lookup, page, segments, type Ctx } from "../_lib/og";

/** /stories/:code — titre (français s'il existe), auteurs, date et première page. */
export async function onRequestGet(ctx: Ctx): Promise<Response> {
  // Un code peut contenir « / » (« Qgr/MYE 12A ») : les segments sont recollés.
  const code = segments(ctx).join("/");
  return page(ctx, code ? await lookup(ctx, "s", code) : undefined);
}
