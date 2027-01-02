"use client";

import Link from "next/link";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { ArrowRight, BookOpen, ChevronDown, FileText, FolderOpen, GraduationCap, LockKeyhole, ScrollText } from "lucide-react";
import { signIn, submitProject } from "@/app/actions";
import { ProjectDetailsFields } from "@/components/project-details-fields";
import { emptyDetails } from "@/lib/project-details";
import { digitCount, emailCodeError, emailCodeHint, emailCodePattern } from "@/lib/email-code";
import { defaultCitationStyle, pathways, type CitationStyle, type StudyMode, type StudyPathway } from "@/lib/workflow";
import { pathwayOutline, templatesFor, type OutlineTemplate } from "@/lib/outline";
import { CitationStyleSelect } from "@/components/primitives";

function EmailActions() {
  const { pending, data } = useFormStatus();
  const resuming = data?.get("intent") === "use-code";
  return (
    <div className="email-actions">
      <button className="button primary" type="submit" disabled={pending}>
        {pending && !resuming ? "Sending code…" : "Send sign-in code"}<ArrowRight size={18} aria-hidden="true" />
      </button>
      <button className="button secondary" type="submit" name="intent" value="use-code" disabled={pending}>
        {pending && resuming ? "Opening code entry…" : "I already have a code"}
      </button>
    </div>
  );
}

export function SignInForm({ pilot }: { pilot: boolean }) {
  const destination = pilot && <input type="hidden" name="destination" value="pilot" />;
  const [state, submit, pending] = useActionState(signIn, null);
  const [codeError, setCodeError] = useState("");
  const messageId = useId();
  const recipientId = useId();
  const entry = useRef<HTMLInputElement>(null);
  const previous = useRef(state);
  useEffect(() => {
    // A pending submit disables the focused button. Respect focus moved elsewhere while waiting.
    if (state !== previous.current && document.activeElement === document.body) {
      entry.current?.focus();
    }
    previous.current = state;
  }, [state]);
  if (state?.step === "code") {
    return (
      <form key="code" className="form-stack" action={submit} onSubmit={() => setCodeError("")}>
        {destination}
        <input name="email" type="hidden" value={state.email} />
        <p id={recipientId} className="sign-in-recipient">Signing in as <strong>{state.email}</strong></p>
        <label className="field">Verification code
          <input ref={entry} name="code" type="text" inputMode="numeric" autoComplete="one-time-code"
            pattern={emailCodePattern(state.codeLength)} title={`Enter exactly ${digitCount(state.codeLength)} digits`} aria-describedby={recipientId + " " + messageId}
            aria-invalid={codeError ? true : undefined} required autoFocus
            onChange={(event) => setCodeError(emailCodeHint(event.currentTarget.value, state.codeLength))}
            onInvalid={(event) => setCodeError(emailCodeError(event.currentTarget.value, state.codeLength))} />
        </label>
        <p id={messageId} className={codeError || !state.tone ? "notice warning" : state.tone === "success" ? "notice success" : "notice"}
          role="status" aria-atomic="true">{codeError || state.message}</p>
        <details className="export-details">
          <summary>Can’t find the code?</summary>
          <p>Check that your inbox matches the address above. Search for PenPal in all mail, including spam.
            If the address is wrong, choose Change email. If the code expired, choose Resend code and use the newest email.</p>
        </details>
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
      {destination}
      <label className="field">Email address
        <input ref={entry} name="email" type="email" inputMode="email" autoComplete="email" aria-describedby="sign-in-guidance" required />
      </label>
      <p className={state ? "notice warning" : "sr-only"} role="status" aria-atomic="true">{state?.message}</p>
      <EmailActions />
    </form>
  );
}

const pathwayIcons = {
  undergraduate: GraduationCap, masters: BookOpen, doctoral: ScrollText, paper: FileText,
};

export function ProjectForm({ id }: { id: string }) {
  const [pathway, setPathway] = useState<StudyPathway>("undergraduate");
  const [title, setTitle] = useState("");
  const [topic, setTopic] = useState("");
  const [details, setDetails] = useState(emptyDetails);
  const [mode, setMode] = useState<StudyMode>("proposal");
  const [template, setTemplate] = useState<OutlineTemplate>();
  const [citationStyle, setCitationStyle] = useState<CitationStyle>(defaultCitationStyle);
  const [consent, setConsent] = useState(false);
  const [state, submit, pending] = useActionState(submitProject, null);
  const templates = templatesFor(pathway);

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
                      onChange={() => { setPathway(id); setTemplate(undefined); }} />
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
                <select name="mode" value={mode} onChange={(event) => setMode(event.target.value as StudyMode)}>
                  <option value="proposal">Research proposal</option>
                  <option value="completed">Completed study</option>
                </select>
                <ChevronDown size={17} aria-hidden="true" />
              </span>
            </label>
            <CitationStyleSelect name="citation_style" value={citationStyle} onChange={setCitationStyle} />
          </div>
          {templates.length > 1 && <label className="field">Document structure
            <span className="select-wrap">
              <select name="template" value={template ?? templates[0].id}
                onChange={(event) => setTemplate(event.target.value as OutlineTemplate)}>
                {templates.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
              <ChevronDown size={17} aria-hidden="true" />
            </span>
          </label>}
          <details className="project-details">
            <summary>Project details (optional)</summary>
            <div className="form-stack">
              <p>Skip any field. You can edit these details in your research profile.</p>
              <label className="field">Research topic
                <input name="topic" value={topic} maxLength={160} placeholder="Use the working title"
                  onChange={event => setTopic(event.target.value)} />
              </label>
              <ProjectDetailsFields fields={details} disabled={pending}
                change={(field, value) => setDetails(current => ({ ...current, [field]: value }))} />
            </div>
          </details>
        </div>
        <aside className="outline" aria-label="Project outline preview">
          <div className="tile-icon"><FolderOpen aria-hidden="true" size={23} /></div>
          <h2>Project outline</h2>
          <ul>{pathwayOutline(pathway, mode, template).map(({ attrs }) =>
            <li key={attrs.id} className={attrs.level === 2 ? "outline-subsection" : undefined}>
              <FileText size={16} aria-hidden="true" />{attrs.title}
            </li>)}</ul>
        </aside>
      </div>
      <div className="setup-footer">
        <div className="privacy">
          <p><LockKeyhole size={16} aria-hidden="true" />Private project</p>
          <Link className="inline-link" href="/app/settings/privacy#providers" target="_blank" rel="noreferrer">
            How PenPal shares data with providers<span className="sr-only"> (opens in a new tab)</span>
          </Link>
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
