export type ListKind = "bullet" | "number";
export type ListMarker = { kind: ListKind; position: number; label: string };

// Headings, tables, plain paragraphs and a change of style start a new sequence.
export function listCounter() {
  let previous: ListKind | undefined;
  let position = 0;
  return (kind?: ListKind | null): ListMarker | undefined => {
    position = kind && previous === kind ? position + 1 : 1;
    previous = kind ?? undefined;
    if (kind) return { kind, position, label: kind === "bullet" ? "•" : position + "." };
  };
}
