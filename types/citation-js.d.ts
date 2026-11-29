declare module "citation-js" {
  export default class Cite {
    constructor(record: unknown);
    format(kind: "citation" | "bibliography", options: {
      format: "text";
      template: "apa";
      lang: "en-US";
    }): string;
  }
}
