/** "james@demo.on-set.app" → "ja***@demo.on-set.app" — for logs only. */
export function redactEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`;
}
