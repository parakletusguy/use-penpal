"use client";

import Link from "next/link";
import { Settings } from "lucide-react";
import { signOut } from "@/app/actions";
import { clearLocalDrafts } from "@/lib/local-draft";

export function SignOutForm({ email }: { email: string }) {
  return <form className="account" action={signOut} onSubmit={clearLocalDrafts}>
    <Link href="/app/settings" aria-label="Account settings" className="icon-button"><Settings size={18} aria-hidden="true" /></Link>
    <span className="avatar" title={email} aria-hidden="true">{email.slice(0, 2).toUpperCase() || "PP"}</span>
    <button type="submit" className="text-button">Sign out</button>
  </form>;
}
