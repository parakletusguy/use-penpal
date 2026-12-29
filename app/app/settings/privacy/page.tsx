import Link from "next/link";
import { AccountDeletionControl } from "@/components/account-deletion";
import { AccountDataExport } from "@/components/account-data-export";
import { PrivateFeedback, ProjectDeletion } from "@/components/privacy-requests";
import { AppHeader } from "@/components/shell";
import { readDeletionReceipts } from "@/lib/privacy-requests";
import { accountDeletionEnabled } from "@/lib/account-deletion";
import { requireSession } from "@/lib/supabase";

export const metadata = { title: "Data and privacy" };

async function listExportProjects({ client, id }: Awaited<ReturnType<typeof requireSession>>) {
  const projects: Array<{ id: string; title: string; lifecycle: string; created_at: string }> = [];
  const pageSize = 200;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await client.from("research_projects").select("id,title,lifecycle,created_at")
      .eq("owner_id", id).order("title").order("id").range(start, start + pageSize - 1);
    if (error) throw error;
    projects.push(...data);
    if (data.length < pageSize) return projects;
  }
}

export default async function PrivacySettings() {
  const session = await requireSession();
  const [projects, receipts] = await Promise.all([
    listExportProjects(session).catch(() => null),
    readDeletionReceipts(session).catch(() => null),
  ]);
  return <>
    <AppHeader email={session.email} />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading heading-actions">
        <div><h1>Data and privacy</h1><p>Download your data, manage project deletion, or send feedback.</p></div>
        <Link className="button secondary" href="/app/settings">Plan and usage</Link>
      </header>
      <section className="panel detail-panel provider-details" id="providers" aria-labelledby="providers-title">
        <h2 id="providers-title">Where your data goes</h2>
        <p>Remove personal details and check your study permissions before sharing research material.</p>
        <details><summary>Account and project storage</summary>
          <p>Vercel hosts PenPal. Supabase handles email sign-in and stores projects, revisions, source text, datasets and account records.
            Deleting an account can leave copies in backups until they expire.</p>
        </details>
        <details><summary>Literature, citations and journals</summary>
          <p>Discover sends search terms and filters to OpenAlex. You can include Crossref. Saving or checking a reference may send
            its DOI or record ID to OpenAlex, Crossref or doi.org. Journal matching sends keywords to DOAJ, OpenAlex and Crossref
            and can check journal identifiers with DOAJ.</p>
        </details>
        <details><summary>Etta and OpenAI</summary>
          <p>Writing suggestions send the passage you confirm. You can add profile details, cited titles and an abstract excerpt.
            Review the text first. Email masking in optional context cannot detect every identifier.</p>
          <p>Claim checks send the claim and supporting text. Matrix suggestions send passages from one source.
            Thematic synthesis sends a query and matched passages. Meaning search sends your query and up to 24 passages
            for indexing. PenPal saves the resulting numerical representations with the passages.</p>
          <p>Use keyword search or edit manually to work without OpenAI. These features request answers or indexing.
            They do not ask for permission to train models on your work.</p>
        </details>
        <details><summary>Paystack test checkout</summary>
          <p>Only the designated test account can open checkout. The pilot is free. PenPal sends Paystack a generated
            test email address, checkout reference, plan, amount in kobo, NGN currency code, card payment option and a link back to Billing.
            The checkout request excludes your sign-in email and research.</p>
          <p>Use test cards only on Paystack’s page. PenPal links the reference to the test account and uses signed
            payment updates to show subscription access, payment records and refunds.</p>
        </details>
        <details><summary>File scanning and statistical analysis</summary>
          <p>PenPal sends uploads to its file scanner. A statistical run sends the selected columns and values, test settings,
            dataset ID, revision and file checksum to a separate analysis worker. Remove participant identifiers before uploading.</p>
        </details>
      </section>
      <AccountDataExport key={session.id} projects={projects} />
      <ProjectDeletion projects={projects} initialReceipts={receipts} />
      {accountDeletionEnabled() && <AccountDeletionControl key={session.id} ownerId={session.id} />}
      <PrivateFeedback />
    </main>
  </>;
}
