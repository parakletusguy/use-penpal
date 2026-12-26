"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Plus } from "lucide-react";
import { outlineOf, sectionControls, type OutlineChange } from "@/lib/outline";
import type { Draft } from "@/lib/workflow";

type SectionForm =
  | { action: "rename"; id: string; original: string; title: string }
  | { action: "add"; parent?: string; title: string };

export function ChapterOutline({ document, current, disabled, onNavigate, onWrite, onChange }: {
  document: Draft;
  current: string;
  disabled: boolean;
  onNavigate: (id: string) => void;
  onWrite: (id: string) => void;
  onChange: (change: OutlineChange) => boolean;
}) {
  const headings = outlineOf(document);
  const entry = headings.find(({ id }) => id === current);
  const controls = sectionControls(document, current);
  const [form, setForm] = useState<SectionForm | null>(null);
  // Caret movement can change the active chapter while an outline edit is open.
  const stale = form && (form.action === "rename"
    ? !headings.some(h => h.id === form.id && h.title === form.original)
    : form.parent !== undefined && !headings.some(h => h.id === form.parent && h.level === 1));
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const panel = useRef<HTMLDetailsElement>(null);

  // In the single-column layout an open outline pushes the manuscript off the first screen.
  useLayoutEffect(() => {
    if (panel.current && window.matchMedia("(max-width: 60rem)").matches) panel.current.open = false;
  }, []);

  return <details ref={panel} className="panel chapter-outline" open>
    <summary>Chapter outline</summary>
    <nav aria-label="Manuscript sections">
      <ol>{headings.map(({ id, title, level }, index) => {
        const parent = level === 2 ? headings.slice(0, index).findLast(({ level }) => level === 1)?.id : undefined;
        if (parent && collapsed.includes(parent) && current !== id) return null;
        const hasChildren = level === 1 && headings[index + 1]?.level === 2;
        const isCollapsed = collapsed.includes(id);
        return <li key={id} className={level === 2 ? "outline-subsection" : undefined}>
          {hasChildren && <button className="icon-button" type="button" aria-expanded={!isCollapsed}
            aria-label={(isCollapsed ? "Expand " : "Collapse ") + title}
            onClick={() => setCollapsed((previous) => isCollapsed ? previous.filter((item) => item !== id) : [...previous, id])}>
            {isCollapsed ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronUp size={15} aria-hidden="true" />}
          </button>}
          <button className="text-button chapter-link" type="button" disabled={disabled}
            aria-current={current === id ? "location" : undefined}
            onClick={() => { setForm(null); onNavigate(id); }}>{title}</button>
        </li>;
      })}</ol>
    </nav>
    {entry && controls && <div className="chapter-actions">
      <button className="button secondary" type="button" disabled={disabled} onClick={() => onWrite(entry.id)}>Write here</button>
      <button className="text-button inline-link" type="button" disabled={disabled}
        onClick={() => setForm({ action: "rename", id: entry.id, original: entry.title, title: entry.title })}>Rename</button>
      <div className="chapter-move" role="group" aria-label="Reorder section">
        <button className="icon-button" type="button" aria-label="Move section up"
          title="Move section up" disabled={disabled || !controls.up}
          onClick={() => onChange({ action: "move", id: entry.id, direction: -1 })}><ChevronUp size={17} aria-hidden="true" /></button>
        <button className="icon-button" type="button" aria-label="Move section down"
          title="Move section down" disabled={disabled || !controls.down}
          onClick={() => onChange({ action: "move", id: entry.id, direction: 1 })}><ChevronDown size={17} aria-hidden="true" /></button>
      </div>
    </div>}
    <div className="chapter-actions">
      <button className="text-button inline-link" type="button" disabled={disabled}
        onClick={() => setForm({ action: "add", title: "" })}><Plus size={15} aria-hidden="true" />Add chapter</button>
      {controls && <button className="text-button inline-link" type="button" disabled={disabled}
        onClick={() => setForm({ action: "add", title: "", parent: controls.parent })}>Add subsection</button>}
    </div>
    {form && <form className="form-stack chapter-form" onSubmit={(event) => {
      event.preventDefault();
      const title = form.title.trim();
      if (disabled || stale || !title) return;
      const change = form.action === "rename"
        ? { action: form.action, id: form.id, title }
        : { action: form.action, id: "section-" + crypto.randomUUID(), title, parent: form.parent };
      if (onChange(change)) {
        if (form.action === "add" && form.parent) setCollapsed((previous) => previous.filter((id) => id !== form.parent));
        setForm(null);
      }
    }}>
      {stale
        ? <p className="notice warning" role="alert">The section changed or was removed. Cancel and choose a section again.</p>
        : form.action === "rename" && <p id="rename-target">Renaming “{form.original}”</p>}
      <label className="field">Section title
        <input required autoFocus maxLength={120} value={form.title} disabled={disabled}
          aria-describedby={!stale && form.action === "rename" ? "rename-target" : undefined}
          onChange={(event) => setForm({ ...form, title: event.target.value })} />
      </label>
      <div className="chapter-actions">
        <button className="button secondary" type="button" onClick={() => setForm(null)}>Cancel</button>
        <button className="button primary" type="submit" disabled={disabled || !!stale}>{form.action === "rename" ? "Save name" : "Add section"}</button>
      </div>
    </form>}
  </details>;
}
