import { lookup, page, segments, type Ctx } from "../_lib/og";

/** /publications/:country/:pub — pays, années, nombre de numéros. */
export async function onRequestGet(ctx: Ctx): Promise<Response> {
  const [country, pub] = segments(ctx);
  return page(ctx, country && pub ? await lookup(ctx, "p", `${country}/${pub}`) : undefined);
}
