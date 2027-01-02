"use client";

import { useEffect, useRef, type ReactNode } from "react";

// Only render this heading for a deliberate result jump, never ordinary browsing.
export function ResultFocus({ as: Heading, children }: { as: "h1" | "h2"; children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) ref.current?.focus();
  }, []);
  return <Heading ref={ref} tabIndex={-1}>{children}</Heading>;
}
