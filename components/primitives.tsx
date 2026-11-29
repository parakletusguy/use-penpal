"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { BadgeCheck, BookOpen, Info, Sparkles, TriangleAlert, X } from "lucide-react";
import { verificationLabels, type Verification } from "@/lib/workflow";

export function AccessBadge({ abstract }: { abstract: string | null }) {
  const Icon = abstract ? BookOpen : Info;
  return <span className={"badge " + (abstract ? "teal" : "neutral")}><Icon size={15} aria-hidden="true" />{abstract ? "Abstract only" : "Metadata only"}</span>;
}

export function VerificationBadge({ status }: { status: Verification }) {
  const Icon = status === "verified" ? BadgeCheck : TriangleAlert;
  return <span className={"badge " + (status === "verified" ? "success" : "warning")}><Icon size={15} aria-hidden="true" />{verificationLabels[status]}</span>;
}

export function EttaHeading() {
  return (
    <div className="etta-heading">
      <span className="tile-icon"><Sparkles aria-hidden="true" size={21} /></span>
      <div><strong>Etta</strong><p>Research assistant</p></div>
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    };
  }, []);

  function dismiss() {
    ref.current?.close();
    onClose();
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }

  return (
    <dialog className="dialog panel" ref={ref} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" type="button" onClick={dismiss} aria-label="Close">
          <X size={21} aria-hidden="true" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
