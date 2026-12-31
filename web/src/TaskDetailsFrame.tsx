import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ExpandIcon, RestoreIcon } from "./icons";
import "./task-details.css";

const NARROW_DETAILS = "(max-width: 680px)";

export function TaskDetailsFrame({ titleId, label, header, onClose, suspendModal = false, notice, children }: {
  titleId: string;
  label: string;
  header: ReactNode;
  onClose: () => void;
  suspendModal?: boolean;
  notice?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const modal = useRef(false);
  const [fullScreen, setFullScreen] = useState(false);
  const toggleLabel = fullScreen ? "Restore side pane" : "Expand card details";

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const narrow = window.matchMedia(NARROW_DETAILS);
    const applyLayout = () => {
      const nextModal = (fullScreen || narrow.matches) && !suspendModal;
      const active = document.activeElement;
      if (dialog.open && modal.current === nextModal) {
        if (nextModal && active === document.body) document.getElementById(titleId)?.focus({ preventScroll: true });
        return;
      }
      // Reopening the frame while a descendant modal is open would put it above that modal.
      if (dialog.querySelector("dialog:modal")) return;
      const previousFocus = active instanceof HTMLElement && dialog.contains(active) ? active : null;
      if (dialog.open) dialog.close();
      modal.current = nextModal;
      if (modal.current) dialog.showModal();
      else dialog.show();
      if (previousFocus?.getClientRects().length) previousFocus.focus({ preventScroll: true });
    };
    const applyAfterAction = (event: Event) => {
      if (event.target !== dialog) applyLayout();
    };
    applyLayout();
    narrow.addEventListener("change", applyLayout);
    dialog.addEventListener("close", applyAfterAction, true);
    return () => {
      narrow.removeEventListener("change", applyLayout);
      dialog.removeEventListener("close", applyAfterAction, true);
    };
  }, [fullScreen, suspendModal, titleId]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  return (
    <dialog ref={ref} className="task-details-frame" aria-labelledby={titleId} data-full-screen={fullScreen || undefined}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !modal.current && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}>
      {notice}
      <aside className="card-details" aria-label={label}>
        <header>
          {header}
          <div className="task-details-actions">
            <button type="button" className="task-details-toggle" aria-label={toggleLabel} title={toggleLabel}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setFullScreen((expanded) => !expanded);
              }}>
              {fullScreen ? <RestoreIcon /> : <ExpandIcon />}
            </button>
            <button type="button" className="close-button" onClick={onClose} aria-label="Close card details">×</button>
          </div>
        </header>
        <div className="task-details-body">{children}</div>
      </aside>
    </dialog>
  );
}
