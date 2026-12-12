import "server-only";
import type { PilotEnrollment } from "@/lib/pilot-consent";
import { writer } from "@/lib/supabase";

export const pilotEnabled = () => process.env.PENPAL_PILOT_ENABLED === "1";

export async function readPilotEnrollment(ownerId: string) {
  const { data, error } = await writer().rpc("read_research_pilot", { p_owner_id: ownerId });
  if (error) throw error;
  return data as PilotEnrollment | null;
}
