import { useContext, useEffect, useRef, type CSSProperties, type RefObject, type ReactNode } from "react";
import { DialogClosing } from "./motion";
import { useEscapeKey } from "./useEscapeKey";

export function ModalIcon({ children }: { children: ReactNode }) {
  return (
    <svg aria-hidden="true" className="modal-icon" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

export function Modal({
  children,
  className = "",
  labelledBy,
  onDismiss,
  overlayClassName = "",
  returnFocusRef,
  style,
}: {
  children: ReactNode;
  className?: string;
  labelledBy?: string;
  onDismiss?: () => void;
  overlayClassName?: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
  style?: CSSProperties;
}) {
  const closing = useContext(DialogClosing);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (closing) return;
    const previous = returnFocusRef?.current ?? document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusableElements = () =>
      [...dialog.querySelectorAll<HTMLElement>(
        [
          "a[href]",
          "button:not([disabled])",
          "input:not([disabled])",
          "select:not([disabled])",
          "textarea:not([disabled])",
          '[tabindex]:not([tabindex="-1"])',
        ].join(","),
      )].filter((element) =>
        element.getClientRects().length > 0 &&
        element.getAttribute("aria-hidden") !== "true",
      );

    const initialFocus = dialog.querySelector<HTMLElement>("[data-initial-focus]") || focusableElements()[0] || dialog;
    initialFocus.focus();

    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = focusableElements();
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    dialog.addEventListener("keydown", trapFocus);
    return () => {
      dialog.removeEventListener("keydown", trapFocus);
      if (previous?.isConnected) previous.focus();
    };
  }, [closing, returnFocusRef]);

  useEscapeKey(closing ? undefined : onDismiss);

  return (
    <div
      className={["settings-modal-overlay", overlayClassName].filter(Boolean).join(" ")}
      onClick={onDismiss}
    >
      <div
        aria-labelledby={labelledBy}
        aria-modal="true"
        className={["settings-modal", className].filter(Boolean).join(" ")}
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="dialog"
        style={style}
        tabIndex={-1}
      >
        {/* Remove keys and QR codes immediately, even while the backdrop fades. */}
        {closing && className === "mfa-wizard-modal" ? null : children}
      </div>
    </div>
  );
}
