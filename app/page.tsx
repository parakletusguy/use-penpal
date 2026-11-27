import { redirect } from "next/navigation";
import { getSession } from "@/lib/supabase";

export default async function Home() {
  redirect(await getSession() ? "/app" : "/login");
}
