import { useLayoutEffect, useRef, type ReactNode } from "react";

export function Modal({
  title,
  children,
  onClose,
  actions,
  className,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  actions?: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPressed = useRef(false);
  const outside = (x: number, y: number) => {
    const bounds = ref.current?.getBoundingClientRect();
    return !!bounds && (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom);
  };
  useLayoutEffect(() => {
    const prior = document.activeElement as HTMLElement;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      prior?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby="modal-title"
      onPointerDown={(e) => {
        backdropPressed.current = e.button === 0 && e.target === e.currentTarget && outside(e.clientX, e.clientY);
      }}
      onPointerCancel={() => { backdropPressed.current = false; }}
      onClick={(e) => {
        const dismiss = backdropPressed.current && e.target === e.currentTarget && outside(e.clientX, e.clientY);
        backdropPressed.current = false;
        if (dismiss) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-heading">
        <h2 id="modal-title">{title}</h2>
        <button className="dialog-close" type="button" aria-label="关闭" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </div>
      {children}
      {actions && <div className="dialog-actions">{actions}</div>}
    </dialog>
  );
}
