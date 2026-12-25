/**
 * Print a self-contained sanitized HTML document via an off-screen iframe so the
 * full app shell never bleeds into printed output or Save-as-PDF.
 */
export function printHtmlDocument(html: string): void {
  const existing = document.getElementById("lm-print-frame");
  if (existing) existing.remove();

  const iframe = document.createElement("iframe");
  iframe.id = "lm-print-frame";
  iframe.setAttribute("sandbox", "allow-same-origin allow-modals");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  iframe.srcdoc = html;

  iframe.onload = () => {
    window.setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        // fallback if WebKit restricts iframe print
        const w = window.open("", "_blank", "noopener,noreferrer,width=860,height=720");
        if (w) {
          w.document.open();
          w.document.write(html);
          w.document.close();
          w.focus();
          w.print();
        }
      } finally {
        window.setTimeout(() => iframe.remove(), 30_000);
      }
    }, 60);
  };

  document.body.appendChild(iframe);
}
