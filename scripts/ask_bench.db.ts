/** Remplace src/db/client.ts dans le banc d'essai : même interface, sur un fichier SQLite local. */
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(process.env.IBB_DB ?? "data/inducks.sqlite", { readOnly: true });
type P = string | number | null;

export async function rows<T>(sql: string, params: P[] = []): Promise<T[]> {
  return db.prepare(sql).all(...params) as T[];
}
export async function one<T>(sql: string, params: P[] = []): Promise<T | null> {
  return ((await rows<T>(sql, params))[0] ?? null) as T | null;
}
export async function query(sql: string, params: P[] = []) {
  const found = await rows<Record<string, unknown>>(sql, params);
  return { rows: found, columns: Object.keys(found[0] ?? {}) };
}
export const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");
export async function fanOut<T>(build: (part: (string | number)[]) => { sql: string; params: P[] }, keys: (string | number)[]) {
  if (!keys.length) return [];
  const { sql, params } = build(keys);
  return rows<T>(sql, params);
}

/** Le manifeste publié avec la base (data/home.ts) : sans intérêt ici. */
export const manifest = async () => ({ version: "", totalBytes: 0, built: null, dump: null });
