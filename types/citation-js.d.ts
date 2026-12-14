declare module "citation-js" {
  export default class Cite {
    static plugins: {
      config: {
        get(name: "@csl"): { styles: { get(name: string): string; add(name: string, xml: string): void } };
      };
    };
    constructor(record: unknown);
    format(kind: "bibliography", options: {
      format: "text";
      template: "apa" | "penpal-harvard-article";
      lang: "en-US";
      asEntryArray: true;
    }): [string, string][];
    format(kind: "citation" | "bibliography", options: {
      format: "text";
      template: "apa" | "harvard1" | "penpal-harvard-article";
      lang: "en-US";
    }): string;
  }
}
