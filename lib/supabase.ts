import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

export async function sessionClient(responseHeaders?: Headers) {
  const jar = await cookies();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;

  return createServerClient(url, key, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll(values, headers) {
        if (responseHeaders) {
          for (const [key, value] of Object.entries(headers)) responseHeaders.set(key, value);
        }
        try {
          for (const { name, value, options } of values) jar.set(name, value, options);
        } catch {
          // The request proxy refreshes cookies for Server Components.
        }
      },
    },
  });
}

export const getSession = cache(async () => {
  const client = await sessionClient();
  if (!client) return null;
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user || user.is_anonymous === true) return null;
  return { client, id: user.id, email: user.email ?? "" };
});

export function isolatedAuthClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Auth is not configured.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function requireSession() {
  const session = await getSession();
  if (!session) redirect("/login");
  return session;
}

export function writer() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Server database credentials are missing.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
