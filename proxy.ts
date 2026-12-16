import { createServerClient, type SetAllCookies } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return NextResponse.next({ request });

  // Supabase sends cache headers on the first cookie write only. Keep
  // every batch until the updated request is ready to forward.
  const writes: Parameters<SetAllCookies>[0] = [];
  const responseHeaders = new Headers();
  const session = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(values, headers) {
        for (const { name, value } of values) request.cookies.set(name, value);
        writes.push(...values);
        for (const [key, value] of Object.entries(headers)) responseHeaders.set(key, value);
      },
    },
  });

  await session.auth.getClaims();
  const response = NextResponse.next({ request, headers: responseHeaders });
  for (const { name, value, options } of writes) response.cookies.set(name, value, options);
  return response;
}

export const config = { matcher: ["/", "/app/:path*", "/login", "/api/projects/:path*", "/api/jobs/:path*"] };
