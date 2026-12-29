import { useLayoutEffect, useRef, type ReactNode } from "react";
import "./task-details.css";

const NARROW_DETAILS = "(max-width: 680px)";

export function TaskDetailsFrame({ titleId, label, onClose, suspendModal = false, notice, children }: {
  titleId: string;
  label: string;
  onClose: () => void;
  suspendModal?: boolean;
  notice?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const modal = useRef(false);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const narrow = window.matchMedia(NARROW_DETAILS);
    const applyLayout = () => {
      const nextModal = narrow.matches && !suspendModal;
      if (dialog.open && modal.current === nextModal) return;
      const active = document.activeElement;
      const previousFocus = active instanceof HTMLElement && dialog.contains(active) ? active : null;
      if (dialog.open) dialog.close();
      modal.current = nextModal;
      if (modal.current) dialog.showModal();
      else dialog.show();
      previousFocus?.focus({ preventScroll: true });
    };
    applyLayout();
    narrow.addEventListener("change", applyLayout);
    return () => narrow.removeEventListener("change", applyLayout);
  }, [suspendModal]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  return (
    <dialog ref={ref} className="task-details-frame" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !modal.current && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}>
      {notice}
      <aside className="card-details" aria-label={label}>{children}</aside>
    </dialog>
  );
}
