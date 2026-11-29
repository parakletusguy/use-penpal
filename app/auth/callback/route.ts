import { redirect } from "next/navigation";
import { sessionClient } from "@/lib/supabase";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const client = await sessionClient();
  const code = url.searchParams.get("code");
  const token = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");

  if (client && code) {
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (!error) redirect("/app");
  } else if (client && token && type === "email") {
    const { error } = await client.auth.verifyOtp({ token_hash: token, type });
    if (!error) redirect("/app");
  }
  redirect("/login?expired=1");
}
