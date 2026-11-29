"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createProject } from "@/lib/repository";
import { requireSession, sessionClient } from "@/lib/supabase";
import { projectInput, projectPath } from "@/lib/workflow";

export type FormState = { message: string; success?: boolean } | null;

export async function signIn(_state: FormState, form: FormData): Promise<FormState> {
  const email = z.email().max(250).safeParse(String(form.get("email") ?? "").trim());
  if (!email.success) return { message: "Enter a valid email address." };
  const client = await sessionClient();
  const origin = process.env.APP_URL ?? (process.env.NODE_ENV === "development" ? "http://localhost:3000" : "");
  if (!client || !origin) return { message: "Sign-in is not configured for this environment." };

  const { error } = await client.auth.signInWithOtp({
    email: email.data,
    options: { emailRedirectTo: new URL("/auth/callback", origin).toString() },
  });
  return error ? { message: "We couldn’t send a sign-in link. Wait a moment and try again." }
    : { message: "Check your inbox for a sign-in link. Open it in this browser.", success: true };
}

export async function signOut() {
  const client = await sessionClient();
  if (client) await client.auth.signOut({ scope: "local" });
  redirect("/login");
}

export async function submitProject(_state: FormState, form: FormData): Promise<FormState> {
  const session = await requireSession();
  const result = projectInput.safeParse(Object.fromEntries(form));
  if (!result.success) return { message: "Enter a 3–140 character title, choose a pathway, and confirm how search terms are shared." };

  const { id, title, pathway, mode } = result.data;
  try {
    await createProject(session, { id, title, pathway, mode });
  } catch {
    return { message: "We couldn’t create the project. Your choices are still here. Try again." };
  }
  redirect(projectPath(id));
}
