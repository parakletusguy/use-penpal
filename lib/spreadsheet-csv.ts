export type Cell = string | number | boolean | null;
const csvFormula = /^[\t\r\n]|^[\s\u200b-\u200d\ufeff]*[=+\-@＝＋－＠]/u;

function csvField(value: Cell) {
  if (value === null) return "";
  if (typeof value !== "string") return String(value);
  const text = (csvFormula.test(value) ? "'" : "") + value;
  return '"' + text.replace(/"/g, '""') + '"';
}

export const csvLine = (cells: Cell[]) => cells.map(csvField).join(",");

export function downloadSheet(name: string, rows: Cell[][]) {
  const sheet = new Blob(["\uFEFF", rows.map(csvLine).join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(sheet);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
