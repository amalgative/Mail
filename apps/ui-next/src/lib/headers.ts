export interface ParsedHeaderRow {
  readonly name: string;
  readonly value: string;
}

const KEY_HEADERS = [
  "from",
  "to",
  "cc",
  "reply-to",
  "return-path",
  "date",
  "subject",
  "message-id",
  "in-reply-to",
  "list-id",
  "list-unsubscribe",
  "authentication-results",
  "dkim-signature",
  "received-spf",
  "x-mailer",
  "user-agent",
] as const;

export function parseRawHeaders(raw: string): {
  summary: ParsedHeaderRow[];
  receivedHops: string[];
  allHeaders: ParsedHeaderRow[];
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  const splitIdx = normalized.indexOf("\n\n");
  const headerBlock = splitIdx >= 0 ? normalized.slice(0, splitIdx) : normalized;
  const unfoldedLines: string[] = [];
  for (const line of headerBlock.split("\n")) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && unfoldedLines.length > 0) {
      unfoldedLines[unfoldedLines.length - 1] += " " + line.trim();
    } else if (line.trim()) {
      unfoldedLines.push(line);
    }
  }
  const allHeaders: ParsedHeaderRow[] = [];
  const receivedHops: string[] = [];
  for (const line of unfoldedLines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    allHeaders.push({ name, value });
    if (name.toLowerCase() === "received") {
      receivedHops.push(value);
    }
  }
  const summary: ParsedHeaderRow[] = [];
  for (const k of KEY_HEADERS) {
    const found = allHeaders.find((h) => h.name.toLowerCase() === k);
    if (found) summary.push(found);
  }
  return { summary, receivedHops, allHeaders };
}
