"use client";

export default function WorkspaceError({ reset }: { reset: () => void }) {
  return (
    <main className="login-wrap">
      <section className="panel login-card">
        <h1>Workspace unavailable</h1>
        <p>PenPal couldn’t load this workspace. Try again in a moment.</p>
        <button className="button primary" type="button" onClick={reset}>Try again</button>
      </section>
    </main>
  );
}
