"use client";

import { useActionState, useState } from "react";
import { ArrowRight, BookOpen, ChevronDown, FileText, FolderOpen, GraduationCap, LockKeyhole, ScrollText } from "lucide-react";
import { signIn, submitProject } from "@/app/actions";
import { defaultCitationStyle, pathways, type CitationStyle, type StudyPathway } from "@/lib/workflow";
import { CitationStyleSelect } from "@/components/primitives";

export function SignInForm() {
  const [state, submit, pending] = useActionState(signIn, null);
  if (state?.step === "code") {
    return (
      <form key="code" className="form-stack" action={submit}>
        <input name="email" type="hidden" value={state.email} />
        <p>Signing in as <strong>{state.email}</strong></p>
        <label className="field">Verification code
          <input name="code" type="text" inputMode="numeric" autoComplete="one-time-code"
            pattern="[0-9]{6}" maxLength={6} required autoFocus />
        </label>
        <p className={state.success ? "notice success" : "notice warning"} role="status">{state.message}</p>
        <button className="button primary" type="submit" name="intent" value="verify" disabled={pending}>
          Sign in<ArrowRight size={18} aria-hidden="true" />
        </button>
        <div className="form-row">
          <button className="button secondary" type="submit" name="intent" value="resend" formNoValidate disabled={pending}>
            Resend code
          </button>
          <button className="button secondary" type="submit" name="intent" value="change-email" formNoValidate disabled={pending}>
            Change email
          </button>
        </div>
      </form>
    );
  }

  return (
    <form key="email" className="form-stack" action={submit}>
      <label className="field">Email address
        <input name="email" type="email" inputMode="email" autoComplete="email" required autoFocus />
      </label>
      {state && <p className="notice warning" role="status">{state.message}</p>}
      <button className="button primary" type="submit" disabled={pending}>
        {pending ? "Sending code…" : "Send sign-in code"}<ArrowRight size={18} aria-hidden="true" />
      </button>
    </form>
  );
}

const pathwayIcons = {
  undergraduate: GraduationCap, masters: BookOpen, doctoral: ScrollText, paper: FileText,
};

const outlines: Record<StudyPathway, string[]> = {
  undergraduate: ["Introduction", "Literature review", "Methodology", "References"],
  masters: ["Introduction", "Literature review", "Research design", "References"],
  doctoral: ["Research problem", "Literature review", "Approach", "References"],
  paper: ["Introduction", "Literature review", "Methods", "References"],
};

export function ProjectForm({ id }: { id: string }) {
  const [pathway, setPathway] = useState<StudyPathway>("undergraduate");
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState("proposal");
  const [citationStyle, setCitationStyle] = useState<CitationStyle>(defaultCitationStyle);
  const [consent, setConsent] = useState(false);
  const [state, submit, pending] = useActionState(submitProject, null);

  return (
    <form action={submit} className="panel setup-card">
      <input type="hidden" name="id" value={id} />
      <header className="page-heading">
        <h1>Create a project</h1>
        <p>Choose a pathway and give your research a working title.</p>
      </header>
      <div className="setup-grid">
        <div className="form-stack">
          <fieldset className="pathways">
            <legend>Research pathway</legend>
            <div className="pathway-grid">
              {pathways.map(({ id, label }) => {
                const Icon = pathwayIcons[id];
                return (
                  <label className="pathway" key={id}>
                    <Icon size={22} aria-hidden="true" />
                    <span>{label}</span>
                    <input type="radio" name="pathway" value={id} checked={pathway === id}
                      onChange={() => setPathway(id)} />
                  </label>
                );
              })}
            </div>
          </fieldset>
          <label className="field">Working title
            <input name="title" value={title} onChange={(event) => setTitle(event.target.value)}
              required minLength={3} maxLength={140} placeholder="Financial inclusion in Nigeria" />
          </label>
          <div className="form-row project-options">
            <label className="field">Study mode
              <span className="select-wrap">
                <select name="mode" value={mode} onChange={(event) => setMode(event.target.value)}>
                  <option value="proposal">Research proposal</option>
                  <option value="completed">Completed study</option>
                </select>
                <ChevronDown size={17} aria-hidden="true" />
              </span>
            </label>
            <CitationStyleSelect name="citation_style" value={citationStyle} onChange={setCitationStyle} />
          </div>
        </div>
        <aside className="outline" aria-label="Project outline preview">
          <div className="tile-icon"><FolderOpen aria-hidden="true" size={23} /></div>
          <h2>Project outline</h2>
          <ul>{outlines[pathway].map((item) => <li key={item}><FileText size={16} aria-hidden="true" />{item}</li>)}</ul>
        </aside>
      </div>
      <div className="setup-footer">
        <div className="privacy">
          <p><LockKeyhole size={16} aria-hidden="true" />Only you can access this project.</p>
          <label className="check">
            <input type="checkbox" name="consent" checked={consent} onChange={(event) => setConsent(event.target.checked)} required />
            <span>Allow PenPal to share the search terms I submit with OpenAlex.</span>
          </label>
        </div>
        <button className="button primary" type="submit" disabled={pending}>
          {pending ? "Creating project…" : "Create project"}<ArrowRight size={18} aria-hidden="true" />
        </button>
      </div>
      {state && <p className="notice warning" role="alert">{state.message}</p>}
    </form>
  );
}
