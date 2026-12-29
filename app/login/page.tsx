import { redirect } from "next/navigation";
import { AppHeader } from "@/components/shell";
import { SignInForm } from "@/components/forms";
import { benchmarkId } from "@/lib/benchmark-deployment";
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
  const benchmark = benchmarkId(process.env.VERCEL_URL);
  const existingOnly = registrationMode(process.env.PENPAL_REGISTRATION_MODE, pilotEnabled(), process.env.VERCEL_URL) === "existing-only";
  return (
    <>
      <AppHeader />
      <main id="main-content" tabIndex={-1} className="login-wrap">
        <section className="panel login-card">
          <header className="page-heading">
            <h1>Sign in to PenPal</h1>
            <p id="sign-in-guidance">{pilot ? "Use the email address on your TRCA pilot invitation."
              : benchmark ? "Sign in with your study email. Each benchmark has a separate session."
              : "Use your email to open your private research workspace."}
              {benchmark && " Enter your code in this tab."}
              {existingOnly && " Sign-in is limited to existing PenPal accounts."}</p>
          </header>
          {expired && <p className="notice warning" role="alert">This sign-in link couldn’t be verified. Request a code below.</p>}
          <SignInForm pilot={pilot} />
        </section>
      </main>
    </>
  );
}
