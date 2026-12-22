import { redirect } from "next/navigation";
import { AppHeader } from "@/components/shell";
import { SignInForm } from "@/components/forms";
import { getSession } from "@/lib/supabase";
import { pilotEnabled } from "@/lib/pilot";
import { registrationMode, signInPath } from "@/lib/sign-in";

export const metadata = { title: "Sign in" };

export default async function Login({ searchParams }: {
  searchParams: Promise<{ expired?: string; destination?: string | string[] }>;
}) {
  const { expired, destination } = await searchParams;
  if (await getSession()) redirect(signInPath(destination));
  const pilot = destination === "pilot";
  const existingOnly = registrationMode(process.env.PENPAL_REGISTRATION_MODE, pilotEnabled()) === "existing-only";
  return (
    <>
      <AppHeader />
      <main id="main-content" tabIndex={-1} className="login-wrap">
        <section className="panel login-card">
          <header className="page-heading">
            <h1>Sign in to PenPal</h1>
            <p id="sign-in-guidance">{pilot ? "Use the email address on your TRCA pilot invitation."
              : "Use your email to open your private research workspace."}
              {existingOnly && " Sign-in is limited to existing PenPal accounts."}</p>
          </header>
          {expired && <p className="notice warning" role="alert">This sign-in link couldn’t be verified. Request a code below.</p>}
          <SignInForm pilot={pilot} />
        </section>
      </main>
    </>
  );
}
