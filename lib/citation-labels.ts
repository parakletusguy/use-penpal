export type CitationOption = {
  id: string;
  title: string;
  inline: string;
  bibliography: string;
  status: "verified" | "user-supplied";
  yearGroup?: { id: string; order: number; date: string };
};

export type CitationChoice = { requested: string | null | undefined; id: string };

// A link from Literature is a request to select one source. Only the current
// project's formatted citations are eligible, even when a link is stale.
export function citationPicker(items: CitationOption[], requested?: string | null, choice?: CitationChoice) {
  const target = requested ? items.find((item) => item.id === requested) : undefined;
  const manual = choice && choice.requested === requested;
  const chosen = manual ? choice.id : requested === undefined ? items[0]?.id : target?.id;
  return {
    chosen,
    target,
    unavailable: requested !== undefined && !target,
    items: target ? [target, ...items.filter((item) => item.id !== target.id)] : items,
  };
}

// The server provides CSL ordering. Only the cited subset changes while
// writing offline, undoing an insertion or comparing two saved revisions.
function yearSuffix(index: number) {
  let suffix = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    suffix = String.fromCharCode(97 + (n - 1) % 26) + suffix;
  }
  return suffix;
}

export function citationLabels(catalog: CitationOption[], activeIds: string[]) {
  const active = new Set(activeIds);
  const groups = new Map<string, CitationOption[]>();
  for (const item of catalog) {
    if (!item.yearGroup) continue;
    const key = item.yearGroup.id;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }

  const results = new Map<string, CitationOption>();
  for (const group of groups.values()) {
    group.sort((a, b) => a.yearGroup!.order - b.yearGroup!.order);
    const cited = group.filter(({ id }) => active.has(id)).length;
    let preceding = 0;
    for (const item of group) {
      const used = active.has(item.id);
      // Preview an unused item as if it alone were added to the manuscript.
      if (cited + (used ? 0 : 1) > 1) {
        const { date } = item.yearGroup!;
        const separator = date === "n.d." ? "-" : date === "no date" ? " " : "";
        const label = date + separator + yearSuffix(preceding);
        results.set(item.id, {
          ...item,
          inline: item.inline.slice(0, -date.length - 1) + label + ")",
          bibliography: item.bibliography.replace("(" + date + ")", "(" + label + ")"),
        });
      }
      if (used) preceding++;
    }
  }
  return catalog.map((item) => results.get(item.id) ?? item);
}

export function referenceOrder(a: CitationOption, b: CitationOption) {
  if (a.yearGroup && b.yearGroup && a.yearGroup.id === b.yearGroup.id) return a.yearGroup.order - b.yearGroup.order;
  return a.bibliography.localeCompare(b.bibliography, "en") || a.id.localeCompare(b.id);
}
