export function normalizeEgyptPhone(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("+20")) return trimmed;
  if (trimmed.startsWith("0")) return `+20${trimmed.slice(1)}`;
  return `+20${trimmed}`;
}
