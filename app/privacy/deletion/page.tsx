import type { Metadata } from "next";
import { AccountDeletionStatus } from "@/components/account-deletion";
import { AppHeader } from "@/components/shell";

export const metadata: Metadata = { title: "Account deletion status · PenPal", robots: "noindex", referrer: "no-referrer" };

export default function DeletionStatusPage() {
  return <>
    <AppHeader title="Privacy" section="Account deletion" />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading"><h1>Account deletion status</h1></header>
      <AccountDeletionStatus />
    </main>
  </>;
}
