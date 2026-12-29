"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { pilotEnabled, readPilotEnrollment } from "@/lib/pilot";
import { confirmPilotDecision } from "@/lib/pilot-decision";
import { pilotConsentVersion } from "@/lib/pilot-consent";
import { getSession, writer } from "@/lib/supabase";

const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("join"), consent: z.literal("on"), version: z.literal(pilotConsentVersion) }),
  z.object({ action: z.literal("rate"), rating: z.enum(["1", "2", "3", "4", "5"]).transform(Number) }),
  z.object({ action: z.literal("withdraw"), confirm: z.literal("yes") }),
]);

type PilotState = { kind: "error" | "saved"; message: string } | null;
const reply = (message: string): PilotState => ({ kind: "error", message });

export async function savePilotDecision(_state: PilotState, form: FormData): Promise<PilotState> {
  const parsed = input.safeParse(Object.fromEntries(form));
  if (!parsed.success) return reply("Check your selection and try again.");
  const action = parsed.data;
  if (action.action !== "withdraw" && !pilotEnabled()) return reply("The pilot is temporarily paused.");
  try {
    const session = await getSession();
    if (!session) return reply("Sign in again to manage your pilot participation.");
    // The invitation on screen may belong to a previous session in this browser.
    const expectedOwner = z.uuid().safeParse(form.get("expectedOwnerId"));
    if (!expectedOwner.success || expectedOwner.data !== session.id) {
      return reply("The signed-in account changed. Reload the TRCA pilot page before continuing.");
    }
    const result = await confirmPilotDecision(action, () => writer().rpc("update_research_pilot", {
      p_owner_id: session.id,
      p_action: action.action,
      p_consent_version: action.action === "join" ? action.version : null,
      p_rating: action.action === "rate" ? action.rating : null,
    }), () => readPilotEnrollment(session.id));
    if (result === "unavailable") return reply("This action is unavailable for your invitation.");
    if (result === "uncertain") return reply("We couldn’t confirm your change. Check your pilot status before trying again.");
  } catch {
    return reply("We couldn’t check your pilot status. Reload this page before trying again.");
  }
  revalidatePath("/app/settings/pilot");
  return { kind: "saved", message: action.action === "rate" ? "Rating saved." : "Participation updated." };
}
