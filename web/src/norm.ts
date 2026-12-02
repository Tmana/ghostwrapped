/** Case/accent/punctuation-insensitive form used for name matching. Mirrors ingest.norm() in Python. */
export function norm(s: string): string {
  const ascii = s.normalize("NFKD").replace(/[^\x00-\x7f]/g, "");
  return ascii.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean).join(" ");
}
