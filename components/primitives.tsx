"use client";

import Image from "next/image";
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { BadgeCheck, BookOpen, ChevronDown, Info, TriangleAlert, X } from "lucide-react";
import { citationStyleLabels, citationStyleSchema, citationStyles, verificationLabels,
  type CitationStyle, type Verification } from "@/lib/workflow";

export function CitationStyleSelect({ value, onChange, name, disabled }: {
  value: CitationStyle;
  onChange: (style: CitationStyle) => void;
  name?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>Citation style</label>
      <span className="select-wrap">
        <select id={id} name={name} value={value} disabled={disabled} onChange={(event) => {
          const style = citationStyleSchema.safeParse(event.target.value);
          if (style.success) onChange(style.data);
        }}>
          {citationStyles.map((style) => <option key={style} value={style}>{citationStyleLabels[style]}</option>)}
        </select>
        <ChevronDown size={17} aria-hidden="true" />
      </span>
    </div>
  );
}

export function AccessBadge({ abstract }: { abstract: string | null }) {
  const Icon = abstract ? BookOpen : Info;
  return <span className={"badge " + (abstract ? "teal" : "neutral")}><Icon size={15} aria-hidden="true" />{abstract ? "Abstract only" : "Metadata only"}</span>;
}

export function VerificationBadge({ status }: { status: Verification }) {
  const Icon = status === "verified" ? BadgeCheck : TriangleAlert;
  return <span className={"badge " + (status === "verified" ? "success" : "warning")}><Icon size={15} aria-hidden="true" />{verificationLabels[status]}</span>;
}

export function UserSuppliedBadge() {
  return <span className="badge neutral"><Info size={15} aria-hidden="true" />User supplied</span>;
}

export function EttaAvatar({ size = 24 }: { size?: number }) {
  return <Image className="etta-avatar" src="/brand/etta-avatar.png" width={size} height={size} alt="" unoptimized />;
}

export function EttaHeading() {
  return (
    <div className="etta-heading">
      <span className="tile-icon"><EttaAvatar size={36} /></span>
      <div><strong>Etta</strong><p>Research assistant</p></div>
    </div>
  );
}

export function useRevisionFocus(version: number | undefined, busy: boolean) {
  const prefix = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (busy) return;
    if (version !== undefined) {
      heading.current?.focus();
    } else if (origin.current) {
      // The original list button was disabled during loading and remounts after Back.
      document.getElementById(origin.current)?.focus();
      origin.current = null;
    }
  }, [busy, version]);

  function revisionButton(number: number) {
    const id = prefix + "-revision-" + number;
    return { id, onClickCapture: () => { origin.current = id; } };
  }
  return { heading, revisionButton };
}

export function Modal({ title, onClose, children, dismissible = true }: {
  title: ReactNode; onClose: () => void; children: ReactNode; dismissible?: boolean;
}) {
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
    if (!dismissible) return;
    ref.current?.close();
    onClose();
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }

  return (
    <dialog className="dialog panel" ref={ref} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" type="button" onClick={dismiss} disabled={!dismissible} aria-label="Close">
          <X size={21} aria-hidden="true" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
