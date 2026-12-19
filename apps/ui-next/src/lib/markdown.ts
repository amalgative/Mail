/** Lightweight zero-dependency Markdown -> safe HTML converter for Compose.
 *  HTML-escapes all untrusted text first and only emits safe formatting tags
 *  and http(s)/mailto links (never javascript: or data: URLs). */

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatInline(escaped: string): string {
  // Inline code first so markers inside backticks stay literal.
  const codes: string[] = [];
  let s = escaped.replace(/`([^`]+)`/g, (_m, inner: string) => {
    const idx = codes.length;
    codes.push(
      `<code style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(128,128,128,0.16);padding:1px 4px;border-radius:3px;">${inner}</code>`,
    );
    return `\u0000CODE${idx}\u0000`;
  });

  // Safe links [label](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrl: string) => {
    const url = rawUrl.trim();
    const low = url.toLowerCase();
    if (low.startsWith("https://") || low.startsWith("http://") || low.startsWith("mailto:")) {
      return `<a href="${url}">${label}</a>`;
    }
    return label;
  });

  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  s = s.replace(/_([^_]+)_/g, "<em>$1</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  return s.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => codes[Number(i)] ?? "");
}

export function markdownToSafeHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // Fenced code block
    if (line.trimStart().startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trimStart().startsWith("```")) {
        codeLines.push(escapeHtml(lines[i]!));
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push(
        `<pre style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(128,128,128,0.14);padding:8px 10px;border-radius:6px;overflow-x:auto;"><code>${codeLines.join("\n")}</code></pre>`,
      );
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }

    // Headings
    const hMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1]!.length;
      out.push(`<h${level}>${formatInline(escapeHtml(hMatch[2]!))}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        qLines.push(formatInline(escapeHtml(lines[i]!.replace(/^\s*>\s?/, ""))));
        i += 1;
      }
      out.push(
        `<blockquote style="margin:6px 0;padding-left:10px;border-left:2px solid rgba(128,128,128,0.4);opacity:0.9;">${qLines.join("<br>")}</blockquote>`,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(`<li>${formatInline(escapeHtml(lines[i]!.replace(/^\s*[-*+]\s+/, "")))}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(`<li>${formatInline(escapeHtml(lines[i]!.replace(/^\s*\d+\.\s+/, "")))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !lines[i]!.trimStart().startsWith("```") &&
      !/^(#{1,3})\s+/.test(lines[i]!) &&
      !/^\s*>\s?/.test(lines[i]!) &&
      !/^\s*[-*+]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!) &&
      !/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(lines[i]!)
    ) {
      pLines.push(formatInline(escapeHtml(lines[i]!)));
      i += 1;
    }
    out.push(`<p>${pLines.join("<br>")}</p>`);
  }

  return out.join("");
}
