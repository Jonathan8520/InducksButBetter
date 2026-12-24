import { lookup, page, segments, type Ctx } from "../_lib/og";

/** /issues/:country/:pub/:number — « Picsou Magazine 272 », sa date et sa couverture. */
export async function onRequestGet(ctx: Ctx): Promise<Response> {
  const [country, pub, number] = segments(ctx);
  if (!country || !pub) return page(ctx, undefined);
  const magazine = await lookup(ctx, "p", `${country}/${pub}`);
  if (!number) return page(ctx, magazine);
  const issue = await lookup(ctx, "i", `${country}/${pub} ${number}`);
  // Un numéro sans couverture n'est pas dans l'index : son magazine suffit à le nommer.
  return page(ctx, issue ?? (magazine ? { ...magazine, title: `${magazine.title} ${number}` } : magazine));
}
