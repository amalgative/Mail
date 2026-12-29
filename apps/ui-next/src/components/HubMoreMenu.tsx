import { useEffect, useRef, useState, type ReactNode } from "react";

interface HubMoreMenuProps {
  readonly label?: ReactNode;
  readonly ariaLabel: string;
  readonly active?: boolean;
  readonly align?: "right" | "left";
  readonly popClassName?: string;
  readonly btnClassName?: string;
  readonly children: (close: () => void) => ReactNode;
}

export function HubMoreMenu({
  label = "•••",
  ariaLabel,
  active = false,
  align = "right",
  popClassName = "",
  btnClassName = "",
  children,
}: HubMoreMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <div className="rp-pop-anchor" ref={wrapRef}>
      <button
        type="button"
        className={`btn ${label === "•••" ? "tasks-more-btn" : ""} ${btnClassName}${open || active ? " active" : ""}`.trim()}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
      >
        {label}
      </button>
      {open && (
        <div
          className={`tasks-hdr-pop ${align === "left" ? "hub-pop-left" : ""} ${popClassName}`.trim()}
          role="menu"
          aria-label={ariaLabel}
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}
