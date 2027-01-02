"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { codesUnavailable, digitCount, emailCodeError, emailCodeLength, type EmailCodeLength } from "@/lib/email-code";
import { pilotEnabled } from "@/lib/pilot";
import { registrationMode, signInPath } from "@/lib/sign-in";
import { createProject } from "@/lib/repository";
import { requireSession, sessionClient } from "@/lib/supabase";
import { projectInput, projectPath } from "@/lib/workflow";
import { savedDetails } from "@/lib/project-details";
import { startingProfile } from "@/lib/research-profile";

type FormState = { message: string } | null;
type SignInState =
  | { step: "email"; message: string }
  | { step: "code"; email: string; codeLength: EmailCodeLength; message: string; tone?: "success" | "neutral" }
  | null;

const signInEmail = z.email().max(250);

export async function signIn(state: SignInState, form: FormData): Promise<SignInState> {
  const intent = form.get("intent");
  if (intent === "change-email") return null;

  const email = signInEmail.safeParse(String(form.get("email") ?? "").trim());
  if (!email.success) return { step: "email", message: "Enter a valid email address." };

  const codeLength = emailCodeLength(process.env.PENPAL_EMAIL_CODE_LENGTH);
  if (!codeLength) return { step: "email", message: codesUnavailable };
  const codeStep = { step: "code" as const, email: email.data, codeLength };
  const digits = digitCount(codeLength);
  if (intent === "use-code") {
    // Reopen the form without replacing a code that is already in the inbox.
    return { ...codeStep, message: `Enter the ${digits}-digit code from your latest PenPal email.`, tone: "success" };
  }
  if (intent === "verify") {
    const token = String(form.get("code") ?? "");
    const message = emailCodeError(token, codeLength);
    if (message) return { ...codeStep, message };

    const client = await sessionClient();
    if (!client) return { ...codeStep, message: "Sign-in is not configured for this environment." };
    const { data, error } = await client.auth.verifyOtp({ email: email.data, token, type: "email" });
    if (error || !data.session) {
      return { ...codeStep, message: "We couldn’t verify that code. Check your latest email or request a new code." };
    }
    redirect(signInPath(form.get("destination")));
  }

  const mode = registrationMode(process.env.PENPAL_REGISTRATION_MODE, pilotEnabled(), process.env.VERCEL_URL);
  if (mode === "invalid") {
    const message = "New codes are temporarily unavailable. You can still use a code you already have.";
    return state?.step === "code" ? { ...codeStep, message } : { step: "email", message };
  }
  const client = await sessionClient();
  const origin = process.env.APP_URL ?? (process.env.NODE_ENV === "development" ? "http://localhost:3000" : "");
  if (!client || !origin) return { step: "email", message: "Sign-in is not configured for this environment." };

  const { error } = await client.auth.signInWithOtp({
    email: email.data,
    options: { emailRedirectTo: new URL("/auth/callback", origin).toString(), shouldCreateUser: mode === "open" },
  });
  // An unknown address and a successful request must look the same in the closed pilot.
  if (mode === "existing-only") {
    return { ...codeStep, tone: "neutral",
      message: `If this address has a PenPal account, check your inbox for ${codeLength === 8 ? "an" : "a"} ${digits}-digit code. If it hasn’t arrived, wait a minute before trying again.` };
  }
  if (error) {
    const message = "We couldn’t send a sign-in code. Wait a moment and try again.";
    return state?.step === "code" ? { ...codeStep, message } : { step: "email", message };
  }
  return { ...codeStep, message: `Check your inbox for ${codeLength === 8 ? "an" : "a"} ${digits}-digit sign-in code.`, tone: "success" };
}

export async function signOut() {
  const client = await sessionClient();
  if (client) await client.auth.signOut({ scope: "local" });
  redirect("/login");
}

export async function submitProject(_state: FormState, form: FormData): Promise<FormState> {
  const session = await requireSession();
  const result = projectInput.safeParse(Object.fromEntries(form));
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    if (["topic", "degree", "discipline", "institution", "language", "targetDate"].includes(String(field))) {
      return { message: "Check the optional project details. Use a valid target date or leave it blank." };
    }
    return { message: "Enter a 3–140 character title, choose a pathway, and confirm how search terms are shared." };
  }

  const { id, title, pathway, mode, citation_style, template, topic } = result.data;
  const details = savedDetails(result.data);
  const profile = topic || Object.keys(details).length ? { ...startingProfile(topic || title), ...details } : undefined;
  try {
    await createProject(session, { id, title, pathway, mode, citation_style }, template, profile);
  } catch {
    return { message: "We couldn’t create the project. Your choices are still here. Try again." };
  }
  redirect(projectPath(id));
}
