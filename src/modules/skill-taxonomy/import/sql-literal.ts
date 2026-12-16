// =============================================================================
// SQL literals for generated migrations. Postgres runs with
// standard_conforming_strings on (the default), so a quote is the only
// character a string literal has to escape.
// =============================================================================

export type SqlScalar = string | number | boolean | null;

/** A literal for one value: 'text' (quotes doubled), 12, true, NULL. */
export function sqlLiteral(value: SqlScalar): string {
  if (value === null) return "NULL";
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error(`not an integer: ${value}`);
    return String(value);
  }
  return value ? "true" : "false";
}

/**
 * `INSERT INTO table (columns) VALUES` one row per line, or "" for no rows
 * (an INSERT without rows is not valid SQL). `indent` prefixes every line.
 */
export function sqlInsertRows(
  table: string,
  columns: readonly string[],
  rows: readonly (readonly SqlScalar[])[],
  indent = "",
): string {
  if (rows.length === 0) return "";
  const values = rows
    .map((row) => `${indent}  (${row.map(sqlLiteral).join(", ")})`)
    .join(",\n");
  return `${indent}INSERT INTO ${table} (${columns.join(", ")}) VALUES\n${values};`;
}
