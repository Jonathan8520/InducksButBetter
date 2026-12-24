/**
 * Questions chiffrées (« qui a le plus dessiné Géo Trouvetou ? ») : l'assistant écrit une
 * requête, elle s'exécute en lecture seule, et une erreur de SQLite lui est renvoyée une fois.
 */
import { query, type QueryResult } from "../db/client";
import { ask, extractSql, isReadOnly, repairSql } from "../lib/ai";

export interface SqlAnswer {
  sql: string;
  /** Résultat, ou l'erreur de la dernière tentative. */
  result: QueryResult | null;
  error: string | null;
  provider: string;
}

export async function askSql(q: string, options: { hints?: string; signal?: AbortSignal; onSql?: (sql: string) => void; maxRows?: number } = {}): Promise<SqlAnswer | null> {
  const { hints, signal, onSql, maxRows = 200 } = options;
  let previous: string | undefined;
  let error: string | undefined;
  let last: SqlAnswer | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await ask({ task: "sql", q, hints, previous, error }, signal);
    const sql = repairSql(extractSql(answer.text) ?? "");
    if (!sql || !isReadOnly(sql)) return last;
    onSql?.(sql);
    try {
      const result = await query(sql, [], { lane: "lab", maxRows, timeoutMs: 40_000 });
      last = { sql, result, error: null, provider: answer.provider };
      if (result.rows.length) return last;
      // Aucune ligne : le plus souvent une mauvaise table ou un mauvais code, pas une vraie réponse.
      previous = sql;
      error = "The query returned no rows. Check the kind values, and that person codes are looked up in person_ tables and character codes in character_ tables.";
    } catch (err) {
      if (signal?.aborted) throw err;
      previous = sql;
      error = err instanceof Error ? err.message : String(err);
      last = { sql, result: null, error, provider: answer.provider };
    }
  }
  return last;
}
