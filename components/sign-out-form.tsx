"use client";

import { signOut } from "@/app/actions";
import { clearLocalDrafts } from "@/lib/local-draft";

export function SignOutForm({ email }: { email: string }) {
  return <form className="account" action={signOut} onSubmit={clearLocalDrafts}>
    <span className="avatar" title={email} aria-hidden="true">{email.slice(0, 2).toUpperCase() || "PP"}</span>
    <button type="submit" className="text-button">Sign out</button>
  </form>;
}
