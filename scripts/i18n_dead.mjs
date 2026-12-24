#!/usr/bin/env node
/**
 * i18n_dead.mjs — Textes que plus rien n'affiche, et textes demandés qui n'existent pas.
 * Usage : node scripts/i18n_dead.mjs   (sort avec 1 s'il en reste)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { transformWithOxc } from "vite";

const src = fileURLToPath(new URL("../src", import.meta.url));
const load = async (lang) => {
  const file = join(src, "i18n", `${lang}.ts`);
  const { code } = await transformWithOxc(readFileSync(file, "utf8"), file);
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)).default;
};
const flat = (o, prefix = "") => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? (f === "i18n" || f === "__tests__" ? [] : files(join(dir, f))) : [join(dir, f)]));

const code = files(src).filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(f, "utf8")).join("\n");
const langs = readdirSync(join(src, "i18n")).filter((f) => /^[a-z]{2}\.ts$/.test(f)).map((f) => f.slice(0, 2));
const base = flat(await load("fr"));
const keys = new Set(base.map((k) => k.replace(/_(?:zero|one|two|few|many|other)$/, "")));
// Une clé composée (« palette.groups.${x} ») garde en vie tout ce qui commence pareil.
const dynamic = [...code.matchAll(/`([a-zA-Z]+(?:\.[a-zA-Z]+)*\.?)\$\{/g)].map((m) => m[1]).filter((p) => p.includes("."));
const used = (k) => code.includes(`"${k}"`) || code.includes(`'${k}'`) || code.includes(`\`${k}\``) || dynamic.some((p) => k.startsWith(p));
const dead = [...keys].filter((k) => !used(k));
const missing = [...new Set([...code.matchAll(/\bt\(\s*"([a-zA-Z]+(?:\.[a-zA-Z0-9]+)+)"/g)].map((m) => m[1]))].filter((k) => !keys.has(k));
let bad = dead.length + missing.length;
if (dead.length) console.log(`Textes sans usage (${dead.length}) :\n  ${dead.join("\n  ")}`);
if (missing.length) console.log(`Textes demandés mais absents (${missing.length}) :\n  ${missing.join("\n  ")}`);
for (const lang of langs) {
  const own = new Set(flat(await load(lang)));
  const lost = base.filter((k) => !own.has(k));
  const extra = [...own].filter((k) => !base.includes(k));
  bad += lost.length + extra.length;
  if (lost.length || extra.length) console.log(`${lang} : manque ${lost.join(", ") || "rien"} ; en trop ${extra.join(", ") || "rien"}`);
}
console.log(bad ? `${bad} à corriger` : `Textes : ${langs.length} langues, ${base.length} clés, tout sert.`);
process.exit(bad ? 1 : 0);
