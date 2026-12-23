/**
 * Banc d'essai de l'assistant : les vraies fonctions du site, sur une base locale et le vrai
 * service en ligne. À relancer avant de changer de modèle ou de consigne.
 *
 *   IBB_DB=data/inducks.sqlite pnpm exec vitest run --config scripts/ask_bench.config.ts
 *   ASK_MODEL=@cf/zai-org/glm-4.7-flash …   pour comparer un autre modèle de la liste
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: { alias: [{ find: /^(\.\.\/)+db\/client$/, replacement: here("./ask_bench.db.ts") }] },
  test: { include: [here("./ask_bench.ts")], testTimeout: 110_000, environment: "node" },
});
