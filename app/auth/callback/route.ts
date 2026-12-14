import { sessionClient } from "@/lib/supabase";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    Location: "/login?expired=1",
  });
  const client = await sessionClient(headers);
  const code = url.searchParams.get("code");
  const token = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");

  if (client && code) {
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (!error) headers.set("Location", "/app");
  } else if (client && token && type === "email") {
    const { error } = await client.auth.verifyOtp({ token_hash: token, type });
    if (!error) headers.set("Location", "/app");
  }
  return new Response(null, { status: 307, headers });
}
