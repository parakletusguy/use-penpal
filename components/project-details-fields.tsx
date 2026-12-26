import type { ProjectDetails } from "@/lib/project-details";

export function ProjectDetailsFields({ fields, change, disabled }: {
  fields: ProjectDetails;
  change: (field: keyof ProjectDetails, value: string) => void;
  disabled: boolean;
}) {
  function input(name: keyof ProjectDetails, label: string, limit?: number, example?: string) {
    return <label className="field">{label}
      <input name={name} type={name === "targetDate" ? "date" : "text"} maxLength={limit}
        value={fields[name] ?? ""} disabled={disabled} placeholder={example}
        onChange={event => change(name, event.target.value)} />
    </label>;
  }
  return <>
    <div className="form-row project-options">
      {input("degree", "Degree", 100, "e.g. MSc")}
      {input("discipline", "Discipline", 100, "e.g. Economics")}
    </div>
    {input("institution", "Institution", 160)}
    <div className="form-row project-options">
      {input("language", "Writing language", 80, "e.g. English")}
      {input("targetDate", "Target date")}
    </div>
  </>;
}
