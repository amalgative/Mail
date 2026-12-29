#!/usr/bin/env node
// Capture up-to-date README screenshots directly from apps/ui-next/dist using
// Playwright + headless Chromium with realistic mock studio data (zero real
// mail or user profile touched).
//
// Outputs into docs/screenshots/:
//   mail-dark.png, mail-light.png, calendar-dark.png,
//   tasks-dark.png, contacts-dark.png, settings-dark.png
//
// Usage: node packaging/capture-readme-shots.mjs
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const MAIL_DIST = process.env.MAIL_DIST || path.join(ROOT, "apps/ui-next/dist");
const OUT_DIR = process.env.SHOT_OUT || path.join(ROOT, "docs/screenshots");
mkdirSync(OUT_DIR, { recursive: true });

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    "/opt/pw-browsers",
    process.env.HOME ? `${process.env.HOME}/.cache/ms-playwright` : undefined,
  ].filter(Boolean);
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root).filter((x) => x.startsWith("chromium"))) {
      for (const leaf of [
        "chrome-linux64/chrome",
        "chrome-linux/chrome",
        "chrome-headless-shell-linux64/chrome-headless-shell",
      ]) {
        const p = `${root}/${d}/${leaf}`;
        if (existsSync(p)) return p;
      }
    }
  }
  return undefined;
}

async function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const pwDir = process.env.PW_MODULES || `${process.env.HOME}/.cache/pw/node_modules`;
  const entry = req.resolve("playwright", { paths: [pwDir] });
  const mod = await import(pathToFileURL(entry).href);
  return mod.chromium ? mod : mod.default;
}

async function launchBrowser() {
  const pw = await loadPlaywright();
  const executablePath = findChrome();
  return pw.chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
    ],
  });
}

const pause = (page, ms = 400) => page.waitForTimeout(ms);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

const NOW_SEC = Math.floor(Date.UTC(2026, 11, 28, 17, 30, 0) / 1000);

const MOCK_EMAIL_HTML = {
  101: `
    <p>Hi Alex and team,</p>
    <p>The <strong>Rev 2 Permit Set</strong> for <strong>Canal Branch Library</strong> is exported from Amalgative Draft and ready for final QA/QC before Monday&rsquo;s city intake. Please review the three items updated since Rev 1:</p>
    <ul>
      <li><strong>Sheet A-101 (Ground Floor Plan):</strong> Stair 109 egress landing widened to <code>5'-0"</code> clear per IBC 1011.6.</li>
      <li><strong>Sheet S-201 (Framing):</strong> Transfer girder <code>G1</code> raised <code>120 mm</code> to clear the Mezzanine HVAC supply trunk.</li>
      <li><strong>Exterior Envelope:</strong> Precast concrete facade fins, bronze screen brackets, and oak interior soffit details reconciled against CSI Section <code>03 30 00</code> and <code>06 40 00</code>.</li>
    </ul>
    <p>The calibrated drawing bundle and summary BOM are attached below. If everything checks out, I&rsquo;ll push the locked set to our self-hosted Plan Room this afternoon.</p>
    <p>Best,<br><strong>Maya Chen, AIA</strong><br>Principal Architect &middot; Amalgative Studio</p>
  `,
  102: `
    <p>Confirmed from structural review &mdash; the widened Stair 109 landing and east Community Room exit pair satisfy Group A-3 egress calculations (occupant load 212).</p>
    <p>I have signed off on <strong>S-201 Rev 2</strong> and uploaded the PE stamp sheet to Redline.</p>
    <p>&mdash; <strong>J. Chen, PE</strong>, Structural Lead</p>
  `,
  103: `
    <p>All three MEP vs. structural clashes on the Mezzanine Gallery are cleared in the latest <code>.ambd</code> model. Zero remaining hard clashes inside the duct soffit zone.</p>
    <p>BCF 3.0 viewpoint report attached for your permit archive.</p>
    <p>Thanks,<br><strong>D. Park, SE</strong></p>
  `,
  104: `
    <p>Hi team, the board-formed concrete fin mock-up and quarter-sawn white oak soffit slats arrived at the shop. Warmth matches the Daylight render closely.</p>
    <p>Let&rsquo;s inspect them together during Tuesday&rsquo;s studio walk.</p>
    <p>&mdash; <strong>Elena Vance</strong>, Materials &amp; Interiors</p>
  `,
  105: `
    <p>Permit submittal <strong>#BLDG-2026-0418</strong> (Canal Branch Library &mdash; New Commercial Assembly) has been logged for completeness check.</p>
    <p>Intake reviewer: Plan Check Unit B. Expected first cycle comments within 10 business days.</p>
  `,
  106: `
    <p>Reminder for Wednesday&rsquo;s site walk along the waterfront promenade. Meet at the south entry ramp at <strong>9:30 AM</strong> with hard hats and offline iPads synced to Plan Room.</p>
    <p>&mdash; <strong>Marcus Thorne</strong>, Construction Manager</p>
  `,
  107: `
    <p><strong>Huddle Completed:</strong> A-101 Ground Floor Plan Review (3 participants, 14 markups resolved, 2 open punch items assigned to Architectural &amp; Structural).</p>
    <p>Open the archive directly from your self-hosted Amalgative Server instance.</p>
  `,
  108: `
    <p>Attached is the Q4 structural engineering invoice for Canal Branch Library (DD &rarr; CD milestone). Net 30 terms apply.</p>
    <p>Thanks,<br><strong>Studio Accounting</strong></p>
  `,
};

function renderMockBodyPage(id, theme) {
  const isLight = theme === "light";
  const bg = isLight ? "#ffffff" : "#1f1f1f";
  const fg = isLight ? "#18181b" : "#e4e4e7";
  const muted = isLight ? "#52525b" : "#a1a1aa";
  const border = isLight ? "#e4e4e7" : "#3f3f46";
  const codeBg = isLight ? "#f4f4f5" : "#27272a";
  const body = MOCK_EMAIL_HTML[id] || MOCK_EMAIL_HTML[101];
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  body { margin: 0; padding: 18px 22px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; font-size: 14px; line-height: 1.6; color: ${fg}; background: ${bg}; }
  p { margin: 0 0 12px; }
  ul { margin: 0 0 14px; padding-left: 20px; }
  li { margin-bottom: 6px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; background: ${codeBg}; padding: 1px 5px; border-radius: 4px; border: 1px solid ${border}; }
  strong { color: ${isLight ? "#09090b" : "#fafafa"}; }
  blockquote { margin: 12px 0; padding-left: 12px; border-left: 2px solid ${border}; color: ${muted}; }
</style>
</head>
<body>${body}</body>
</html>`;
}

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url || "/", "http://127.0.0.1");
      if (parsed.pathname.startsWith("/mock-body/")) {
        const id = Number(parsed.pathname.split("/").pop()) || 101;
        const theme = parsed.searchParams.get("theme") || "dark";
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderMockBodyPage(id, theme));
        return;
      }
      let rel = decodeURIComponent(parsed.pathname);
      if (rel === "/") rel = "/index.html";
      const filePath = path.join(MAIL_DIST, rel);
      if (!filePath.startsWith(MAIL_DIST) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
        const fallback = path.join(MAIL_DIST, "index.html");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(readFileSync(fallback));
        return;
      }
      res.writeHead(200, { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream" });
      res.end(readFileSync(filePath));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function buildMockInitScript() {
  return () => {
    const cfg = window.__MOCK_CFG;
    const now = cfg.now;
    const FLAG_SEEN = 1;
    const FLAG_FLAGGED = 2;

    const accounts = [
      {
        id: 1,
        displayName: "Studio",
        email: "alex@studio.example",
        state: "syncing",
        enabled: true,
        needsReconsent: false,
        detail: null,
        since: null,
        pushBroken: false,
        pushDetail: null,
        pushSince: null,
      },
    ];

    const mailboxes = [
      { id: 1, accountId: 1, accountName: "Studio", name: "INBOX", path: "INBOX", role: "inbox", total: 8, unread: 3 },
      { id: 2, accountId: 1, accountName: "Studio", name: "Sent", path: "Sent", role: "sent", total: 42, unread: 0 },
      { id: 3, accountId: 1, accountName: "Studio", name: "Drafts", path: "Drafts", role: "drafts", total: 1, unread: 0 },
      { id: 4, accountId: 1, accountName: "Studio", name: "Archive", path: "Archive", role: "archive", total: 128, unread: 0 },
      { id: 5, accountId: 1, accountName: "Studio", name: "Junk", path: "Junk", role: "junk", total: 2, unread: 0 },
      { id: 6, accountId: 1, accountName: "Studio", name: "Trash", path: "Trash", role: "trash", total: 0, unread: 0 },
    ];

    const messages = [
      {
        id: 101,
        senderDisplay: "Maya Chen, AIA",
        senderName: "Maya Chen, AIA",
        senderAddr: "maya.chen@studio.example",
        subject: "Canal Branch Library — Rev 2 Permit Set Ready",
        preview: "Stair 109 widened to 5'-0\" clear, girder G1 raised 120 mm, and concrete fin details reconciled against CSI 03 30 00…",
        dateReceived: now - 420,
        flags: FLAG_FLAGGED,
        flagColours: 1,
        hasAttachments: true,
        threadId: 101,
        threadCount: 3,
      },
      {
        id: 102,
        senderDisplay: "J. Chen, PE",
        senderName: "J. Chen, PE",
        senderAddr: "j.chen@struct.example",
        subject: "Re: Stair 109 Landing Clearance & Structural Steel",
        preview: "Confirmed from structural review — Group A-3 egress calculations pass with the east exit pair. S-201 Rev 2 signed.",
        dateReceived: now - 3100,
        flags: 0,
        flagColours: 0,
        hasAttachments: true,
        threadId: 102,
        threadCount: 2,
      },
      {
        id: 103,
        senderDisplay: "D. Park, SE",
        senderName: "D. Park, SE",
        senderAddr: "d.park@mep.example",
        subject: "Mezzanine Transfer Girder G1 Clash Cleared",
        preview: "All three MEP vs. structural clashes on the Mezzanine Gallery are cleared in the latest .ambd model. BCF 3.0 attached.",
        dateReceived: now - 9400,
        flags: FLAG_SEEN | FLAG_FLAGGED,
        flagColours: 2,
        hasAttachments: true,
        threadId: 103,
        threadCount: 1,
      },
      {
        id: 104,
        senderDisplay: "Elena Vance",
        senderName: "Elena Vance",
        senderAddr: "elena@materials.example",
        subject: "Material Samples: Precast Fins & Oak Soffit",
        preview: "The board-formed concrete fin mock-up and quarter-sawn white oak soffit slats arrived at the shop.",
        dateReceived: now - 21600,
        flags: 0,
        flagColours: 0,
        hasAttachments: true,
        threadId: 104,
        threadCount: 1,
      },
      {
        id: 105,
        senderDisplay: "City Permit Intake",
        senderName: "City Permit Intake",
        senderAddr: "permits@city.example",
        subject: "Submittal #BLDG-2026-0418 Logged for Review",
        preview: "Completeness check scheduled with Plan Check Unit B. Expected first cycle comments within 10 business days.",
        dateReceived: now - 86400,
        flags: FLAG_SEEN,
        flagColours: 0,
        hasAttachments: false,
        threadId: 105,
        threadCount: 1,
      },
      {
        id: 106,
        senderDisplay: "Marcus Thorne",
        senderName: "Marcus Thorne",
        senderAddr: "m.thorne@build.example",
        subject: "Site Walk Schedule: Waterfront Promenade",
        preview: "Meet at the south entry ramp Wednesday at 9:30 AM with hard hats and offline iPads synced to Plan Room.",
        dateReceived: now - 142000,
        flags: FLAG_SEEN,
        flagColours: 0,
        hasAttachments: false,
        threadId: 106,
        threadCount: 2,
      },
      {
        id: 107,
        senderDisplay: "Amalgative Server",
        senderName: "Amalgative Server",
        senderAddr: "collab@studio.example",
        subject: "Huddle Summary: A-101 Ground Floor Review",
        preview: "3 participants, 14 markups resolved, 2 open punch items assigned to Architectural & Structural.",
        dateReceived: now - 224000,
        flags: FLAG_SEEN,
        flagColours: 0,
        hasAttachments: false,
        threadId: 107,
        threadCount: 1,
      },
      {
        id: 108,
        senderDisplay: "Studio Accounting",
        senderName: "Studio Accounting",
        senderAddr: "accounting@studio.example",
        subject: "Q4 Structural Consultant Invoice — DD to CD",
        preview: "Attached is the Q4 invoice for Canal Branch Library (DD → CD milestone). Net 30 terms apply.",
        dateReceived: now - 310000,
        flags: FLAG_SEEN,
        flagColours: 0,
        hasAttachments: true,
        threadId: 108,
        threadCount: 1,
      },
    ];

    const attachmentsByMsg = {
      101: [
        { partId: 1, partPath: "2", filename: "A-101_Ground_Floor_Rev2.pdf", mimeType: "application/pdf", sizeBytes: 4281400, downloaded: true },
        { partId: 2, partPath: "3", filename: "Canal_Library_Takeoff_BOM.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sizeBytes: 186200, downloaded: true },
      ],
      102: [
        { partId: 3, partPath: "2", filename: "S-201_Framing_Signed.pdf", mimeType: "application/pdf", sizeBytes: 2110400, downloaded: true },
      ],
      103: [
        { partId: 4, partPath: "2", filename: "Mezzanine_Clashes_BCF3.bcfzip", mimeType: "application/octet-stream", sizeBytes: 540200, downloaded: true },
      ],
      104: [
        { partId: 5, partPath: "2", filename: "Oak_Soffit_Sample_Sheet.pdf", mimeType: "application/pdf", sizeBytes: 1420000, downloaded: true },
      ],
      108: [
        { partId: 6, partPath: "2", filename: "Invoice_2026-Q4_Canal.pdf", mimeType: "application/pdf", sizeBytes: 94200, downloaded: true },
      ],
    };

    const calendars = [
      { id: 1, uuid: "cal-studio", name: "Studio", colour: "#22c55e", kind: "local", readOnly: false, visible: true },
      { id: 2, uuid: "cal-site", name: "Site Visits", colour: "#3b82f6", kind: "caldav", readOnly: false, visible: true },
      { id: 3, uuid: "cal-team", name: "Team Dates", colour: "#f59e0b", kind: "local", readOnly: false, visible: true },
    ];

    const utc = (d, h = 10, m = 0) => Math.floor(new Date(2026, 11, d, h, m, 0).getTime() / 1000);
    const events = [
      { eventId: 1, calendarId: 1, calendarName: "Studio", calendarColour: "#22c55e", calendarKind: "local", readOnly: false, uid: "ev-1", recurrenceId: "", summary: "Permit Set QA/QC", description: "Final drawing check before city intake", location: "Design Studio B", startUtc: utc(2, 10, 0), endUtc: utc(2, 11, 30), tzid: "America/Los_Angeles", isAllDay: false, isRecurring: false, rrule: null, isOverride: false, contactId: null, age: null, alarmOffsetSecs: 900, attendees: ["maya.chen@studio.example", "j.chen@struct.example"] },
      { eventId: 2, calendarId: 2, calendarName: "Site Visits", calendarColour: "#3b82f6", calendarKind: "caldav", readOnly: false, uid: "ev-2", recurrenceId: "", summary: "Canal Excavation Walk", description: "Survey control pins & sheet piles", location: "South Promenade", startUtc: utc(4, 14, 0), endUtc: utc(4, 15, 30), tzid: "America/Los_Angeles", isAllDay: false, isRecurring: false, rrule: null, isOverride: false, contactId: null, age: null, alarmOffsetSecs: 1800, attendees: ["m.thorne@build.example"] },
      { eventId: 3, calendarId: 1, calendarName: "Studio", calendarColour: "#22c55e", calendarKind: "local", readOnly: false, uid: "ev-3", recurrenceId: "", summary: "Structural Coordination", description: "Transfer girder G1 clearances", location: "Huddle Room", startUtc: utc(8, 9, 30), endUtc: utc(8, 10, 30), tzid: "America/Los_Angeles", isAllDay: false, isRecurring: true, rrule: "FREQ=WEEKLY;BYDAY=TU", isOverride: false, contactId: null, age: null, alarmOffsetSecs: 600, attendees: ["j.chen@struct.example", "d.park@mep.example"] },
      { eventId: 4, calendarId: 1, calendarName: "Studio", calendarColour: "#22c55e", calendarKind: "local", readOnly: false, uid: "ev-4", recurrenceId: "", summary: "Material Mock-Up Review", description: "Concrete fins & oak soffit slats", location: "Model Shop", startUtc: utc(14, 15, 0), endUtc: utc(14, 16, 30), tzid: "America/Los_Angeles", isAllDay: false, isRecurring: false, rrule: null, isOverride: false, contactId: null, age: null, alarmOffsetSecs: 600, attendees: ["elena@materials.example"] },
      { eventId: 5, calendarId: 3, calendarName: "Team Dates", calendarColour: "#f59e0b", calendarKind: "local", readOnly: false, uid: "ev-5", recurrenceId: "", summary: "Permit Cycle Cutoff", description: "BLDG-2026-0418 submission window", location: null, startUtc: utc(18, 0, 0), endUtc: utc(18, 23, 59), tzid: "America/Los_Angeles", isAllDay: true, isRecurring: false, rrule: null, isOverride: false, contactId: null, age: null, alarmOffsetSecs: null, attendees: [] },
      { eventId: 6, calendarId: 1, calendarName: "Studio", calendarColour: "#22c55e", calendarKind: "local", readOnly: false, uid: "ev-6", recurrenceId: "", summary: "Client Design Review", description: "Presentation deck & Milestone Map", location: "Canal Library Site Office", startUtc: utc(22, 13, 0), endUtc: utc(22, 14, 30), tzid: "America/Los_Angeles", isAllDay: false, isRecurring: false, rrule: null, isOverride: false, contactId: null, age: null, alarmOffsetSecs: 900, attendees: ["maya.chen@studio.example", "elena@materials.example"] },
      { eventId: 7, calendarId: 2, calendarName: "Site Visits", calendarColour: "#3b82f6", calendarKind: "caldav", readOnly: false, uid: "ev-7", recurrenceId: "", summary: "Promenade Site Walk", description: "Ramp cheek walls & drainage", location: "South Entry Ramp", startUtc: utc(29, 9, 30), endUtc: utc(29, 11, 0), tzid: "America/Los_Angeles", isAllDay: false, isRecurring: false, rrule: null, isOverride: false, contactId: null, age: null, alarmOffsetSecs: 1800, attendees: ["m.thorne@build.example"] },
      { eventId: 8, calendarId: 1, calendarName: "Studio", calendarColour: "#22c55e", calendarKind: "local", readOnly: false, uid: "ev-8", recurrenceId: "", summary: "Q4 Project Closeout", description: "Archive snapshots & budgets", location: "Studio Main", startUtc: utc(30, 11, 0), endUtc: utc(30, 12, 0), tzid: "America/Los_Angeles", isAllDay: false, isRecurring: false, rrule: null, isOverride: false, contactId: null, age: null, alarmOffsetSecs: 600, attendees: [] },
    ];

    const taskLists = [
      { id: 1, name: "Studio", colour: "#22c55e", kind: "local", accountId: null, accountLabel: "Local", readOnly: false },
      { id: 2, name: "Permit Submittal", colour: "#3b82f6", kind: "caldav", accountId: 1, accountLabel: "Studio", readOnly: false },
      { id: 3, name: "Site Visits", colour: "#f59e0b", kind: "local", accountId: null, accountLabel: "Local", readOnly: false },
    ];

    const tasks = [
      {
        id: 1,
        calendarId: 2,
        uid: "t-1",
        summary: "Finalize Rev 2 Permit Set QA/QC",
        description: "Verify drawing bundle before city intake:\n- [x] Stair 109 landing widened to 5'-0\" clear\n- [x] Girder G1 raised 120 mm for HVAC trunk\n- [ ] Reconcile CSI 06 40 00 oak soffit notes\n- [ ] Push locked PDF set to Plan Room",
        status: "NEEDS-ACTION",
        priority: 1,
        dueUtc: utc(28, 17, 0),
        completedUtc: null,
        isAllDay: false,
        rrule: null,
        updatedAt: now - 1800,
      },
      {
        id: 2,
        calendarId: 1,
        uid: "t-2",
        summary: "Confirm Tuesday oak soffit mock-up walk",
        description: "Coordinate time with Elena Vance in the Model Shop.",
        status: "NEEDS-ACTION",
        priority: 5,
        dueUtc: utc(28, 15, 0),
        completedUtc: null,
        isAllDay: false,
        rrule: null,
        updatedAt: now - 3600,
      },
      {
        id: 3,
        calendarId: 3,
        uid: "t-3",
        summary: "Sync offline iPads before Promenade walk",
        description: "Download A-101 and S-201 Rev 2 sheets from Plan Room.",
        status: "NEEDS-ACTION",
        priority: 5,
        dueUtc: utc(29, 8, 30),
        completedUtc: null,
        isAllDay: false,
        rrule: null,
        updatedAt: now - 7200,
      },
      {
        id: 4,
        calendarId: 2,
        uid: "t-4",
        summary: "Archive Q4 consultant invoices",
        description: "Attach signed S-201 invoice to closeout folder.",
        status: "NEEDS-ACTION",
        priority: 9,
        dueUtc: utc(31, 17, 0),
        completedUtc: null,
        isAllDay: true,
        rrule: null,
        updatedAt: now - 10800,
      },
      {
        id: 5,
        calendarId: 1,
        uid: "t-5",
        summary: "Update studio spec template with CSI 03 30 00 notes",
        description: "Share board-formed concrete finish standard with project architects.",
        status: "NEEDS-ACTION",
        priority: 5,
        dueUtc: null,
        completedUtc: null,
        isAllDay: false,
        rrule: null,
        updatedAt: now - 14400,
      },
      {
        id: 6,
        calendarId: 2,
        uid: "t-6",
        summary: "Upload PE-stamped S-201 framing sheet",
        description: "Confirmed received from J. Chen, PE.",
        status: "COMPLETED",
        priority: 1,
        dueUtc: utc(26, 17, 0),
        completedUtc: now - 86400,
        isAllDay: false,
        rrule: null,
        updatedAt: now - 86400,
      },
    ];

    const contacts = [
      { id: 1, addressBookId: 1, uid: "c-maya", displayName: "Maya Chen, AIA", givenName: "Maya", familyName: "Chen", organization: "Amalgative Studio", title: "Principal Architect", birthday: "1985-04-12", isVip: true, emails: ["maya.chen@studio.example"], phones: ["+1 (503) 555-0148"] },
      { id: 2, addressBookId: 1, uid: "c-jchen", displayName: "J. Chen, PE", givenName: "Julian", familyName: "Chen", organization: "Pacific Structural Engineers", title: "Structural Lead", birthday: null, isVip: true, emails: ["j.chen@struct.example"], phones: ["+1 (503) 555-0192"] },
      { id: 3, addressBookId: 1, uid: "c-dpark", displayName: "D. Park, SE", givenName: "Devon", familyName: "Park", organization: "Cascade MEP Consulting", title: "Senior Mechanical Engineer", birthday: null, isVip: false, emails: ["d.park@mep.example"], phones: ["+1 (503) 555-0164"] },
      { id: 4, addressBookId: 1, uid: "c-mrivera", displayName: "M. Rivera, AIA", givenName: "Mateo", familyName: "Rivera", organization: "Amalgative Studio", title: "Project Architect", birthday: null, isVip: false, emails: ["m.rivera@studio.example"], phones: ["+1 (503) 555-0123"] },
      { id: 5, addressBookId: 1, uid: "c-elena", displayName: "Elena Vance", givenName: "Elena", familyName: "Vance", organization: "Vance Material Atelier", title: "Specification Consultant", birthday: null, isVip: false, emails: ["elena@materials.example"], phones: ["+1 (503) 555-0177"] },
      { id: 6, addressBookId: 1, uid: "c-marcus", displayName: "Marcus Thorne", givenName: "Marcus", familyName: "Thorne", organization: "Riverfront Builders", title: "Construction Manager", birthday: null, isVip: false, emails: ["m.thorne@build.example"], phones: ["+1 (503) 555-0135"] },
    ];

    const aiSettings = {
      enabled: false,
      egressMode: "local_only",
      monthlyCapMicros: 5000000,
      features: {
        summarise: true,
        draftReply: true,
        extract: true,
        semanticFind: true,
        nlFallback: true,
        triage: true,
        schedule: true,
      },
    };

    window.__pendingTheme = cfg.theme;

    window.__TAURI__ = {
      core: {
        invoke: async (cmd, args = {}) => {
          switch (cmd) {
            case "wm_button_layout":
              return { left: [], right: ["minimize", "maximize", "close"] };
            case "modifier_default":
              return "ctrl";
            case "selftest_requested":
              return false;
            case "take_launch_action":
              return null;
            case "ui_ready":
            case "compose_ready":
              return null;
            case "account_status":
              return accounts;
            case "list_mailboxes":
              return mailboxes;
            case "smart_mailboxes":
              return [];
            case "list_threads":
            case "list_messages":
            case "list_unified_messages":
              return { rows: messages, total: messages.length, offset: 0, sortKeySlot: "date" };
            case "search_messages": {
              const q = String(args?.query || "").toLowerCase();
              const hits = q
                ? messages.filter(
                    (m) =>
                      m.senderAddr.toLowerCase().includes(q.replace(/^from:/, "")) ||
                      m.senderDisplay.toLowerCase().includes(q.replace(/^from:/, "")) ||
                      m.subject.toLowerCase().includes(q),
                  )
                : messages;
              return { rows: hits, total: hits.length, usedIndex: true };
            }
            case "list_thread_messages": {
              const tid = Number(args?.threadId || args?.messageId || 101);
              const matched = messages.filter((m) => m.id === tid);
              return matched.length ? matched : [messages[0]];
            }
            case "message_body": {
              const id = Number(args?.messageId || args?.id || 101);
              const msg = messages.find((m) => m.id === id) || messages[0];
              const isBlockedShot = msg.id === 102;
              return {
                messageId: msg.id,
                frameUrl: `${cfg.baseUrl}/mock-body/${msg.id}?theme=${cfg.bodyTheme}`,
                sourceType: "text/html",
                remoteImages: isBlockedShot ? 2 : 0,
                droppedCids: 0,
                senderAddr: msg.senderAddr,
                senderDisplay: msg.senderDisplay,
                remoteAllowed: !isBlockedShot,
                error: null,
                attachments: attachmentsByMsg[msg.id] || [],
                unsubscribeUrl: null,
                unsubscribeMailto: null,
                unsubscribeOneClick: false,
                readReceiptTo: null,
                amalgativeBanner: null,
                senderTrust: {
                  status: "verified",
                  spf: "pass",
                  dkim: "pass",
                  dmarc: "pass",
                  dkimDomain: msg.senderAddr.split("@")[1] || "studio.example",
                  replyToMismatch: false,
                  returnPathMismatch: false,
                  displayNameSpoof: false,
                  warnings: [],
                  summary: "SPF, DKIM, and DMARC passed",
                },
                toAddrs: JSON.stringify([{ name: "Alex Mercer", addr: "alex@studio.example" }]),
                ccAddrs: null,
                accountEmail: "alex@studio.example",
                accountName: "Studio",
                blockedTrackerCount: isBlockedShot ? 2 : 0,
                trackerDomains: isBlockedShot ? ["track.struct.example", "open.pixel.example"] : [],
              };
            }
            case "message_imip":
            case "verify_message_crypto":
            case "get_contact_photo":
              return null;
            case "list_calendars":
              return calendars;
            case "list_occurrences":
              return events;
            case "list_task_lists":
              return taskLists;
            case "list_tasks": {
              const inc = Boolean(args?.includeCompleted);
              return inc ? tasks : tasks.filter((t) => t.status !== "COMPLETED");
            }
            case "list_contacts":
              return contacts;
            case "list_follow_ups":
            case "list_subscriptions":
            case "list_drafts":
            case "list_outbox":
            case "list_snoozed":
            case "amalgative_list_mentions":
            case "amalgative_list_filed_for_message":
            case "amalgative_list_cloud_projects":
            case "amalgative_mcp_list_tools":
            case "list_automation_templates":
            case "list_automation_runs":
            case "list_pending_approvals":
              return [];
            case "list_profiles":
              return { profiles: [{ name: "default", active: true }], current: "default" };
            case "get_oauth_provider_config":
              return {
                googleClientId: "",
                hasGoogleClientSecret: false,
                microsoftClientId: "0386c7d0-a1f3-438f-b16a-e3ac9e9f964d",
                microsoftTenantId: "common",
                microsoftGraphEnabled: true,
                googleConfiguredVia: "none",
                microsoftConfiguredVia: "build",
              };
            case "amalgative_get_config":
              return {
                configured: false,
                baseUrl: "",
                username: "",
                hasToken: false,
                autoSync: false,
              };
            case "get_local_vault_status":
              return { enabled: false, unlocked: true, hasRecoveryKey: false };
            case "get_ai_settings":
              return aiSettings;
            case "get_ai_usage":
              return { monthInputTokens: 0, monthOutputTokens: 0, monthCachedTokens: 0, monthCostMicros: 0, monthlyCapMicros: 5000000, requestCount: 0 };
            case "list_provider_profiles":
              return [{ id: 1, name: "Local Ollama (Private)", kind: "ollama", model: "llama3.2", baseUrl: "http://127.0.0.1:11434", secretHandle: null, isDefault: true, isLocal: true }];
            case "list_mcp_servers":
            case "list_automations":
              return [];
            case "list_audit_log":
              return [];
            case "list_dav_sources":
              return [
                { id: 1, kind: "caldav", name: "Studio CalDAV", url: "https://dav.studio.example/calendars", username: "alex@studio.example", hasPassword: true, intervalSecs: 900, enabled: true, lastSyncAt: now - 180, lastStatus: "ok", lastError: null },
              ];
            case "list_previous_recipients":
              return contacts.map((c) => ({ email: c.emails[0], name: c.displayName, count: 5 }));
            case "suggest_recipients":
              return contacts.map((c) => ({ email: c.emails[0], name: c.displayName, source: "contact" }));
            case "crypto_status":
              return { gpgAvailable: true, gpgsmAvailable: false, opensslAvailable: true, keys: [] };
            case "get_autostart":
              return false;
            case "get_desktop_integration_status":
              return { installed: true, desktopEntryPath: "~/.local/share/applications/amalgative-mail.desktop", appImagePath: null };
            default:
              console.warn("[mock:unhandled]", cmd);
              return null;
          }
        },
      },
      event: {
        listen: async () => () => {},
        emit: async () => {},
      },
    };
  };
}

async function openMailPage(browser, { url, theme = "dark", bodyTheme = theme }) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(
    (cfg) => { window.__MOCK_CFG = cfg; },
    { baseUrl: new URL(url).origin, theme, bodyTheme, now: NOW_SEC },
  );
  await ctx.addInitScript(buildMockInitScript());
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.error("[pageerror]", e.message));
  page.on("console", (m) => {
    if (m.type() === "error") console.error("[console.error]", m.text());
  });
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await pause(page, 1200);
  await page.evaluate((t) => {
    if (typeof window.__setTheme === "function") window.__setTheme(t);
  }, theme);
  await pause(page, 400);
  return { ctx, page };
}

async function selectMessageByText(page, text) {
  const byText = page.getByText(text).first();
  if (await byText.count()) {
    await byText.click().catch(() => {});
    await pause(page, 700);
    return;
  }
  const firstRow = page.locator('[role="option"], .msg-row, .list-row').first();
  if (await firstRow.count()) {
    await firstRow.click().catch(() => {});
    await pause(page, 700);
  }
}

const { server, url: baseUrl } = await startStaticServer();
const browser = await launchBrowser();
try {
  // 1. mail-dark.png
  {
    const { ctx, page } = await openMailPage(browser, { url: baseUrl, theme: "dark" });
    await selectMessageByText(page, "Canal Branch Library — Rev 2 Permit Set Ready");
    await page.mouse.move(2, 2);
    await pause(page, 400);
    await page.screenshot({ path: path.join(OUT_DIR, "mail-dark.png") });
    console.log("Captured mail-dark.png");
    await ctx.close();
  }

  // 2. mail-light.png
  {
    const { ctx, page } = await openMailPage(browser, { url: baseUrl, theme: "light", bodyTheme: "light" });
    await selectMessageByText(page, "Re: Stair 109 Landing Clearance");
    await page.mouse.move(2, 2);
    await pause(page, 400);
    await page.screenshot({ path: path.join(OUT_DIR, "mail-light.png") });
    console.log("Captured mail-light.png");
    await ctx.close();
  }

  // 3. calendar-dark.png
  {
    const { ctx, page } = await openMailPage(browser, { url: baseUrl, theme: "dark" });
    await page.locator('[aria-label="Calendar"]').first().click();
    await pause(page, 900);
    await page.mouse.move(2, 2);
    await pause(page, 300);
    await page.screenshot({ path: path.join(OUT_DIR, "calendar-dark.png") });
    console.log("Captured calendar-dark.png");
    await ctx.close();
  }

  // 4. tasks-dark.png
  {
    const { ctx, page } = await openMailPage(browser, { url: baseUrl, theme: "dark" });
    await page.locator('button[aria-label="Tasks"]').first().click();
    await pause(page, 900);
    const firstTask = page.getByText("Finalize Rev 2 Permit Set QA/QC").first();
    if (await firstTask.count()) {
      await firstTask.click().catch(() => {});
      await pause(page, 500);
    }
    await page.mouse.move(2, 2);
    await pause(page, 300);
    await page.screenshot({ path: path.join(OUT_DIR, "tasks-dark.png") });
    console.log("Captured tasks-dark.png");
    await ctx.close();
  }

  // 5. contacts-dark.png
  {
    const { ctx, page } = await openMailPage(browser, { url: baseUrl, theme: "dark" });
    await page.locator('[aria-label="Contacts"]').first().click();
    await pause(page, 900);
    await page.mouse.move(2, 2);
    await pause(page, 300);
    await page.screenshot({ path: path.join(OUT_DIR, "contacts-dark.png") });
    console.log("Captured contacts-dark.png");
    await ctx.close();
  }

  // 6. settings-dark.png
  {
    const { ctx, page } = await openMailPage(browser, { url: baseUrl, theme: "dark" });
    await selectMessageByText(page, "Canal Branch Library — Rev 2 Permit Set Ready");
    await page.evaluate(() => {
      if (typeof window.__openSettings === "function") window.__openSettings();
    });
    await pause(page, 600);
    await page.mouse.move(2, 2);
    await pause(page, 300);
    await page.screenshot({ path: path.join(OUT_DIR, "settings-dark.png") });
    console.log("Captured settings-dark.png");
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
