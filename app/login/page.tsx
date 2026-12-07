import { redirect } from "next/navigation";
import { AppHeader } from "@/components/shell";
import { SignInForm } from "@/components/forms";
import { getSession } from "@/lib/supabase";

export const metadata = { title: "Sign in" };

export default async function Login({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  if (await getSession()) redirect("/app");
  const { expired } = await searchParams;
  return (
    <>
      <AppHeader />
      <main id="main-content" tabIndex={-1} className="login-wrap">
        <section className="panel login-card">
          <header className="page-heading">
            <h1>Sign in to PenPal</h1>
            <p>Use your email to open your private research workspace.</p>
          </header>
          {expired && <p className="notice warning" role="alert">This sign-in link couldn’t be verified. Request a code below.</p>}
          <SignInForm />
        </section>
      </main>
    </>
  );
}
