// Operator CLI only. Never import from the application.
import { createClient } from "@supabase/supabase-js";
import { createInterface } from "node:readline/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const project = "rftwytllryzfxpjihhmh";
const origin = "https://" + project + ".supabase.co";
const settings = z.object({
  PENPAL_PILOT_TEST_PROJECT_REF: z.literal(project),
  PENPAL_PILOT_TEST_SECRET_KEY: z.string().regex(/^sb_secret_[a-zA-Z0-9_-]{20,}$/),
  PENPAL_PILOT_TEST_OWNER_ID: z.uuid(),
  PENPAL_PILOT_TEST_EMAIL: z.email(),
  PENPAL_PILOT_TEST_COHORT: z.enum(["trca-january", "trca-february"]),
  PENPAL_PILOT_TEST_OPENS_AT: z.iso.datetime(),
  PENPAL_PILOT_TEST_CLOSES_AT: z.iso.datetime(),
  PENPAL_PILOT_TEST_MODE: z.enum(["check", "insert"]).default("check"),
});
const timestamp = z.iso.datetime({ offset: true });
const participant = z.object({
  id: z.uuid(), email: z.email(), email_confirmed_at: timestamp, is_anonymous: z.literal(false),
  banned_until: timestamp.nullish(), deleted_at: z.null().optional(), email_change: z.literal("").nullish(),
});
type Environment = Record<string, string | undefined>;

export async function prepareEnrollment(env: Environment, confirm: () => Promise<boolean>, send: typeof fetch = fetch) {
  const config = settings.safeParse(env);
  if (!config.success) throw new Error("Check the isolated project and required pilot settings.");
  const s = config.data;
  const invitation = { owner_id: s.PENPAL_PILOT_TEST_OWNER_ID, cohort: s.PENPAL_PILOT_TEST_COHORT,
    opens_at: s.PENPAL_PILOT_TEST_OPENS_AT, closes_at: s.PENPAL_PILOT_TEST_CLOSES_AT };
  const closes = Date.parse(invitation.closes_at);
  if (!(Date.parse(invitation.opens_at) < closes && closes > Date.now())) throw new Error("Invalid or expired window.");

  // No credentials from the web app. Restrict requests to the isolated project, even on redirects.
  const client = createClient(origin, s.PENPAL_PILOT_TEST_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.origin !== origin) throw new Error("Unexpected destination.");
      return send(input, { ...options, redirect: "error", signal: AbortSignal.timeout(12000) });
    } },
  });
  const table = "research_pilot_enrollments";
  async function check() {
    const { data, error } = await client.auth.admin.getUserById(invitation.owner_id);
    const user = participant.safeParse(data?.user);
    if (error || !user.success || user.data.id !== invitation.owner_id ||
        user.data.email.toLowerCase() !== s.PENPAL_PILOT_TEST_EMAIL.toLowerCase() ||
        Date.parse(user.data.email_confirmed_at) > Date.now() ||
        (user.data.banned_until && Date.parse(user.data.banned_until) > Date.now())) {
      throw new Error("Could not verify the approved account.");
    }
    const result = await client.from(table).select("owner_id").eq("owner_id", invitation.owner_id).limit(1);
    if (result.error || result.status !== 200 || !Array.isArray(result.data) || result.data.length !== 0) {
      throw new Error("An enrollment exists or could not be ruled out.");
    }
  }
  await check();
  if (s.PENPAL_PILOT_TEST_MODE === "check") return "checked";
  if (!await confirm()) return "cancelled";
  await check(); // An operator can leave the prompt open while the account changes.
  if (closes <= Date.now()) throw new Error("Expired window.");
  const result = await client.from(table).insert(invitation).select("owner_id,cohort,opens_at,closes_at").single();
  const returned = z.object({ owner_id: z.uuid(), cohort: z.string(), opens_at: timestamp, closes_at: timestamp }).safeParse(result.data);
  if (result.error || result.status !== 201 || !returned.success || returned.data.owner_id !== invitation.owner_id ||
      returned.data.cohort !== invitation.cohort || Date.parse(returned.data.opens_at) !== Date.parse(invitation.opens_at) ||
      Date.parse(returned.data.closes_at) !== closes) throw new Error("Unconfirmed invitation. Check before retrying.");
  return "inserted";
}

async function confirmInsert() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const reply = await readline.question("After verifying the approved account and dates, type PREPARE to create one benchmark invitation row. ");
    return reply === "PREPARE";
  } finally { readline.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 2) throw new Error("Arguments are not supported.");
    const result = await prepareEnrollment(process.env, confirmInsert);
    console.log({
      checked: "Preflight passed. No invitation was created.",
      cancelled: "Cancelled. No invitation was created.",
      inserted: "One invitation saved. No message, consent or access grant was issued.",
    }[result]);
  } catch {
    // Do not print request details, input values, addresses or provider error objects.
    console.error("Unable to confirm the operation. Check account eligibility and existing invitations before retrying.");
    process.exitCode = 1;
  }
}
