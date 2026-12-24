import type { StoreBox } from "../components/Sidebar";

export interface FolderNode {
  /** Stable collapse key, e.g. `mb:${id}` or `virt:${accountId}:${path}`. */
  readonly key: string;
  /** `null` for synthesized `\Noselect` virtual container nodes. */
  readonly box: StoreBox | null;
  readonly name: string;
  /** Human path, e.g. `"travel / europe 1"`. */
  readonly fullLabel: string;
  readonly depth: number;
  readonly children: readonly FolderNode[];
  /** Own unread count plus all descendants' unread counts. */
  readonly subtreeUnread: number;
}

const SYSTEM_ROLES = new Set([
  "inbox",
  "drafts",
  "sent",
  "archive",
  "junk",
  "trash",
  "all",
]);

function effectiveRole(role: string | null, name: string): string {
  const r = (role ?? "").toLowerCase();
  if (r) return r;
  const n = name.trim().toLowerCase();
  if (n === "inbox") return "inbox";
  if (n === "drafts") return "drafts";
  if (n === "sent" || n === "sent messages") return "sent";
  if (n === "archive") return "archive";
  if (n === "junk" || n === "spam") return "junk";
  if (n === "trash" || n === "deleted messages") return "trash";
  return "";
}

function roleRank(role: string): number {
  switch (role) {
    case "inbox":
      return 0;
    case "drafts":
      return 1;
    case "sent":
      return 2;
    case "archive":
      return 3;
    case "junk":
      return 4;
    case "trash":
      return 5;
    case "all":
      return 6;
    default:
      return 7;
  }
}

function isGmailRootContainer(path: string): boolean {
  const lower = path.trim().toLowerCase();
  return lower === "[gmail]" || lower === "[google mail]";
}

function stripGmailPrefix(path: string, delim: string): string {
  const lower = path.toLowerCase();
  for (const prefix of [`[gmail]${delim}`, `[google mail]${delim}`]) {
    if (lower.startsWith(prefix)) {
      return path.slice(prefix.length);
    }
  }
  return path;
}

interface MutableNode {
  key: string;
  box: StoreBox | null;
  name: string;
  roleForSort: string;
  children: MutableNode[];
}

/**
 * Build a hierarchical folder tree for one account's mailboxes.
 *
 * - Transparently unwraps Gmail's `[Gmail]/` or `[Google Mail]/` container when
 *   it holds child folders and zero direct messages.
 * - Honors `parentId` first, then falls back to splitting non-Graph `path` on
 *   `delimiter` so nested paths work even before a rediscovery pass fills `parent_id`.
 * - Synthesizes virtual non-selectable container nodes for missing `\Noselect`
 *   intermediate ancestors (e.g. `Projects/2025` -> virtual `Projects` -> `2025`).
 * - Pins top-level system-role folders (`inbox`, `drafts`, `sent`, `archive`,
 *   `junk`, `trash`, `all`) to root while still nesting custom folders created
 *   inside them (such as `INBOX/Sub`).
 */
export function buildAccountFolderTree(boxes: readonly StoreBox[]): FolderNode[] {
  if (boxes.length === 0) return [];

  const acctId = boxes[0]!.accountId;
  const hasGmailChildren = boxes.some((b) => {
    const delim = b.delimiter && b.delimiter.length === 1 ? b.delimiter : "/";
    const lower = b.path.toLowerCase();
    return lower.startsWith(`[gmail]${delim}`) || lower.startsWith(`[google mail]${delim}`);
  });

  // Omit bare `[Gmail]` / `[Google Mail]` row if it has children and no direct mail.
  const omittedIds = new Set<number>();
  if (hasGmailChildren) {
    for (const b of boxes) {
      if (isGmailRootContainer(b.path) && b.total === 0) {
        omittedIds.add(b.id);
      }
    }
  }

  const visibleBoxes = boxes.filter((b) => !omittedIds.has(b.id));
  const nodeById = new Map<number, MutableNode>();
  const nodeByLogicalPath = new Map<string, MutableNode>();
  const virtualByPath = new Map<string, MutableNode>();

  for (const b of visibleBoxes) {
    const delim = b.delimiter && b.delimiter.length === 1 ? b.delimiter : "/";
    const logical = hasGmailChildren ? stripGmailPrefix(b.path, delim) : b.path;
    const role = (b.role ?? "").toLowerCase();
    const isSystem = SYSTEM_ROLES.has(role);
    const node: MutableNode = {
      key: `mb:${b.id}`,
      box: b,
      name: b.name,
      roleForSort: effectiveRole(b.role, b.name),
      children: [],
    };
    nodeById.set(b.id, node);
    if (!b.path.startsWith("graph:") && !isSystem) {
      nodeByLogicalPath.set(logical, node);
    } else if (!b.path.startsWith("graph:") && isSystem) {
      // Allow non-system subfolders like `INBOX/Sub` to attach to `INBOX`.
      nodeByLogicalPath.set(b.path, node);
    }
  }

  // Case-insensitive INBOX lookup helper without mutating StoreBox.
  const inboxNode = visibleBoxes.find((b) => b.path.toLowerCase() === "inbox");
  if (inboxNode) {
    const n = nodeById.get(inboxNode.id);
    if (n) {
      nodeByLogicalPath.set("INBOX", n);
    }
  }

  const getOrCreateVirtual = (
    path: string,
    segmentName: string,
    delim: string,
    roots: MutableNode[],
  ): MutableNode => {
    const existingReal = nodeByLogicalPath.get(path);
    if (existingReal) return existingReal;
    const existingVirt = virtualByPath.get(path);
    if (existingVirt) return existingVirt;

    const virt: MutableNode = {
      key: `virt:${acctId}:${path}`,
      box: null,
      name: segmentName,
      roleForSort: "",
      children: [],
    };
    virtualByPath.set(path, virt);

    const cut = path.lastIndexOf(delim);
    if (cut > 0) {
      const parentPath = path.slice(0, cut);
      const pCut = parentPath.lastIndexOf(delim);
      const pName = pCut >= 0 ? parentPath.slice(pCut + 1) : parentPath;
      const parentNode = getOrCreateVirtual(parentPath, pName, delim, roots);
      parentNode.children.push(virt);
    } else {
      roots.push(virt);
    }
    return virt;
  };

  const roots: MutableNode[] = [];
  const attached = new Set<string>();

  const attachChild = (parent: MutableNode, child: MutableNode) => {
    if (parent === child || attached.has(child.key)) return;
    parent.children.push(child);
    attached.add(child.key);
  };

  // First pass: attach boxes with valid non-omitted `parentId`.
  for (const b of visibleBoxes) {
    const node = nodeById.get(b.id)!;
    const isSystem = SYSTEM_ROLES.has((b.role ?? "").toLowerCase());
    if (isSystem) continue;
    if (b.parentId !== null && b.parentId !== b.id && !omittedIds.has(b.parentId)) {
      const parent = nodeById.get(b.parentId);
      if (parent) {
        attachChild(parent, node);
      }
    }
  }

  // Second pass: attach remaining non-Graph boxes by splitting logical path on delimiter.
  for (const b of visibleBoxes) {
    const node = nodeById.get(b.id)!;
    if (attached.has(node.key)) continue;

    const isSystem = SYSTEM_ROLES.has((b.role ?? "").toLowerCase());
    if (isSystem || b.path.startsWith("graph:")) {
      roots.push(node);
      attached.add(node.key);
      continue;
    }

    const delim = b.delimiter && b.delimiter.length === 1 ? b.delimiter : "/";
    const logical = hasGmailChildren ? stripGmailPrefix(b.path, delim) : b.path;
    const cut = logical.lastIndexOf(delim);
    if (cut > 0) {
      const parentPath = logical.slice(0, cut);
      const exactParent =
        nodeByLogicalPath.get(parentPath) ??
        (parentPath.toLowerCase() === "inbox" ? nodeByLogicalPath.get("INBOX") : undefined);
      if (exactParent && exactParent !== node) {
        attachChild(exactParent, node);
      } else {
        const pCut = parentPath.lastIndexOf(delim);
        const pName = pCut >= 0 ? parentPath.slice(pCut + 1) : parentPath;
        const virtParent = getOrCreateVirtual(parentPath, pName, delim, roots);
        attachChild(virtParent, node);
      }
    } else {
      roots.push(node);
      attached.add(node.key);
    }
  }

  // Guard against any accidental parentId cycle leaving nodes detached.
  const reachable = new Set<string>();
  const markReachable = (n: MutableNode) => {
    if (reachable.has(n.key)) return;
    reachable.add(n.key);
    for (const c of n.children) markReachable(c);
  };
  for (const r of roots) markReachable(r);
  for (const b of visibleBoxes) {
    const node = nodeById.get(b.id)!;
    if (!reachable.has(node.key)) {
      roots.push(node);
      markReachable(node);
    }
  }

  const finalize = (
    nodes: MutableNode[],
    depth: number,
    ancestors: readonly string[],
  ): FolderNode[] => {
    const sorted = [...nodes].sort((a, b) => {
      if (depth === 0) {
        const ra = roleRank(a.roleForSort);
        const rb = roleRank(b.roleForSort);
        if (ra !== rb) return ra - rb;
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

    return sorted.map((n) => {
      const labelParts = [...ancestors, n.name];
      const children = finalize(n.children, depth + 1, labelParts);
      const ownUnread = n.box?.unread ?? 0;
      const childrenUnread = children.reduce((sum, c) => sum + c.subtreeUnread, 0);
      return {
        key: n.key,
        box: n.box,
        name: n.name,
        fullLabel: labelParts.join(" / "),
        depth,
        children,
        subtreeUnread: ownUnread + childrenUnread,
      };
    });
  };

  return finalize(roots, 0, []);
}

export function flattenFolderTree(nodes: readonly FolderNode[]): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (list: readonly FolderNode[]) => {
    for (const n of list) {
      out.push(n);
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}
