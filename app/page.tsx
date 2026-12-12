import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { ArrowUpRight, BadgeCheck } from "lucide-react";
import { getSession } from "@/lib/supabase";
import styles from "./landing.module.css";

export const metadata: Metadata = {
  title: "PenPal · Research you can trace",
  description: "Find scholarly sources, check what they support, and write with verified citations in PenPal.",
  icons: { icon: "/brand/penpal-mark.jpeg" },
};

const workflow = [
  ["Find literature", "Search scholarly records and save the sources that matter to your project."],
  ["Check the evidence", "See what you can access and trace claims to the passages you have."],
  ["Cite as you write", "Insert citations from saved references and keep your bibliography in sync."],
] as const;

function publishedWaitlistUrl() {
  const url = URL.parse(process.env.PENPAL_WAITLIST_URL ?? "");
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return null;
  const shortForm = url.hostname === "forms.gle" && /^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname);
  const publicForm = url.hostname === "docs.google.com" && /^\/forms\/d\/(?:e\/)?[A-Za-z0-9_-]+\/viewform\/?$/.test(url.pathname);
  return shortForm || publicForm ? url.toString() : null;
}

export default async function Home() {
  if (await getSession()) redirect("/app");
  const waitlist = publishedWaitlistUrl();

  return (
    <div className={styles.landing}>
      <header className={styles.header}><div className={`${styles.shell} ${styles.headerInner}`}>
        <Link className={styles.logo} href="/">
          <Image src="/brand/penpal-mark.jpeg" alt="" width={35} height={35} priority />PenPal
        </Link>
        <nav className={styles.nav} aria-label="Main">
          <a href="#workflow">How it works</a>
          <Link className={styles.signIn} href="/login">Sign in</Link>
        </nav>
      </div></header>
      <main id="main-content" tabIndex={-1}>
        <section className={`${styles.shell} ${styles.hero}`} aria-labelledby="hero-title">
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>A workspace for academic research</p>
            <h1 id="hero-title">Research you can <em>trace.</em></h1>
            <p className={styles.lede}>Find scholarly sources, check what they support, and write with verified citations. PenPal brings the work together with Etta, your research assistant.</p>
            <a className={styles.primary} href={waitlist ?? "#waitlist"}>Join the waitlist <ArrowUpRight size={18} aria-hidden="true" /></a>
          </div>
          <figure className={styles.preview}>
            <div className={styles.workspaceCard}>
              <div className={styles.workspaceBar}><span>PenPal / Literature</span><span>Example workspace</span></div>
              <div className={styles.workspaceBody}>
                <p className={styles.workspaceLabel}>Saved source</p>
                <p className={styles.workspaceTitle}>ImageNet Classification with Deep Convolutional Neural Networks</p>
                <p className={styles.workspaceMeta}>Krizhevsky, Sutskever &amp; Hinton · 2017</p>
                <p className={styles.verified}><BadgeCheck size={15} aria-hidden="true" /> Bibliographic details verified</p>
                <div className={styles.draft}>
                  <p className={styles.workspaceLabel}>In your draft</p>
                  <p>Convolutional networks advanced large-scale image classification <strong>(Krizhevsky et al., 2017).</strong></p>
                </div>
              </div>
            </div>
            <figcaption className={styles.etta}>
              <Image src="/brand/etta-avatar.png" alt="" width={35} height={35} />
              <div><strong>Etta</strong><span>Open the source behind a citation</span></div>
            </figcaption>
          </figure>
        </section>
        <section className={`${styles.shell} ${styles.workflow}`} id="workflow" aria-labelledby="workflow-title">
          <h2 id="workflow-title">From question to cited draft</h2>
          <div className={styles.steps}>
            {workflow.map(([title, description]) => <div key={title}><h3>{title}</h3><p>{description}</p></div>)}
          </div>
        </section>
        <section className={`${styles.shell} ${styles.waitlistShell}`} id="waitlist" aria-labelledby="waitlist-title">
          <div className={styles.waitlist}>
            <div><h2 id="waitlist-title">Join the PenPal waitlist</h2><p>Leave your email to hear when early access opens.</p></div>
            {waitlist
              ? <a className={styles.primary} href={waitlist}>Open the signup form <ArrowUpRight size={18} aria-hidden="true" /></a>
              : <p className={styles.waitlistStatus}>Waitlist registration opens soon.</p>}
          </div>
        </section>
      </main>
      <footer className={`${styles.shell} ${styles.footer}`}><span>PenPal</span><Link href="/login">Sign in</Link></footer>
    </div>
  );
}
