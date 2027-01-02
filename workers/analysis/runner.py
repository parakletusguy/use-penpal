"""Run a fixed PenPal statistical job from UTF-8 JSON on standard input."""

from collections import Counter
from dataclasses import dataclass, field
import hashlib
import json
import math
from pathlib import Path
import platform
import re
import sys
import warnings

import numpy as np
import scipy
from scipy import stats


SCHEMA_VERSION = 1
RUNNER_VERSION = "1.0.1"
MAX_INPUT_BYTES = 6 * 1024 * 1024
MAX_ROWS = 10_000
MAX_NUMBER = 1e100
CONFIDENCE = 0.95
PROCEDURES = {
    "descriptive": ("number",), "frequency": ("any",),
    "chi-square": ("category", "category"), "welch": ("number", "category"),
    "paired-t": ("number", "number"), "one-sample-t": ("number",),
    "pearson": ("number", "number"), "linear-regression": ("number", "number"),
}
INFERENTIAL = set(PROCEDURES) - {"descriptive", "frequency"}
SHA256 = re.compile(r"[a-f0-9]{64}")
UUID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")


class BadInput(ValueError):
    pass


class AnalysisBlocked(ValueError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def reject_duplicates(pairs):
    record = dict(pairs)
    if len(record) != len(pairs):
        raise BadInput("Use unique JSON field names.")
    return record


def reject_literal(_):
    raise BadInput("Use valid JSON values.")


def require_keys(value, keys):
    if not isinstance(value, dict) or value.keys() != keys:
        raise BadInput("The job fields do not match the requested procedure.")


def bounded_integer(value, minimum, maximum):
    return type(value) is int and minimum <= value <= maximum


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def safe_text(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit and all(
        ord(char) not in range(0xD800, 0xE000) and (ord(char) >= 32 or char in "\t\n\r") for char in value
    )


def cell_matches(value, kind):
    if kind == "number":
        return type(value) in (int, float) and -MAX_NUMBER <= value <= MAX_NUMBER
    if kind == "boolean":
        return type(value) is bool
    return safe_text(value, 4000)


def validate_job(job):
    require_keys(job, {"schemaVersion", "dataset", "parameters", "columns", "rows"})
    if not bounded_integer(job["schemaVersion"], SCHEMA_VERSION, SCHEMA_VERSION):
        raise BadInput("This job uses an unsupported input schema.")
    dataset = job["dataset"]
    require_keys(dataset, {"id", "revision", "sha256", "parserVersion"})
    if not (matches(UUID, dataset["id"]) and matches(SHA256, dataset["sha256"])
            and bounded_integer(dataset["revision"], 0, 2_000_000_000)
            and bounded_integer(dataset["parserVersion"], 1, 2_000_000_000)):
        raise BadInput("Identify the saved dataset and revision.")
    params = job["parameters"]
    procedure = params.get("procedure") if isinstance(params, dict) else None
    if not isinstance(procedure, str) or procedure not in PROCEDURES:
        raise BadInput("Choose a supported procedure.")
    extra = {"groups"} if procedure == "welch" else {"nullMean"} if procedure == "one-sample-t" else set()
    require_keys(params, {"procedure", "variables"} | extra)
    if procedure == "one-sample-t" and not cell_matches(params["nullMean"], "number"):
        raise BadInput("Enter a finite comparison mean within the supported numeric range.")
    columns, rows = job["columns"], job["rows"]
    expected = PROCEDURES[procedure]
    if not isinstance(columns, list) or len(columns) != len(expected):
        raise BadInput("Choose the required number of columns for this procedure.")
    for column, role in zip(columns, expected, strict=True):
        require_keys(column, {"id", "name", "type"})
        kind = column["type"]
        if (not bounded_integer(column["id"], 1, 80) or not safe_text(column["name"], 180)
                or not column["name"].strip() or kind not in ("number", "boolean", "text", "date")):
            raise BadInput("Use valid names, identifiers and types for selected columns.")
        if (role == "number" and kind != "number") or (role == "category" and kind not in ("text", "boolean")):
            raise BadInput("The selected column types do not fit this procedure.")
    identifiers = [column["id"] for column in columns]
    variables = params["variables"]
    if (not isinstance(variables, list) or not all(bounded_integer(number, 1, 80) for number in variables)
            or variables != identifiers or len(identifiers) != len(set(identifiers))):
        raise BadInput("Choose distinct columns in procedure order.")
    if procedure == "welch":
        groups = params["groups"]
        if (not isinstance(groups, list) or len(groups) != 2 or groups[0] == groups[1]
                or not all(cell_matches(group, columns[1]["type"]) for group in groups)):
            raise BadInput("Choose two distinct groups from the grouping column.")
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_ROWS:
        raise BadInput("Choose a dataset with one to 10,000 records.")
    for row in rows:
        if not isinstance(row, list) or len(row) != len(columns):
            raise BadInput("Every input record must contain the selected columns.")
        for value, column in zip(row, columns, strict=True):
            if value is None or (isinstance(value, dict) and value.keys() == {"invalid"} and value["invalid"] is True):
                continue
            if not cell_matches(value, column["type"]):
                raise BadInput("Input values must use the selected column types and supported numeric range.")


@dataclass
class Result:
    procedure: str
    counts: dict
    assumptions: list = field(default_factory=list)
    cautions: list = field(default_factory=list)
    metrics: dict = field(default_factory=dict)
    tables: list = field(default_factory=list)
    chart: dict | None = None
    blocker: dict | None = None

    def warn(self, code, message):
        self.cautions.append({"code": code, "message": message})

    def data(self):
        return {"status": "blocked" if self.blocker else "completed", "procedure": self.procedure,
                "counts": self.counts, "assumptions": self.assumptions, "warnings": self.cautions,
                "metrics": self.metrics, "tables": self.tables, "chart": self.chart, "blockedReason": self.blocker}


def complete_rows(job, output):
    groups = job["parameters"].get("groups")
    complete = []
    for row in job["rows"]:
        if any(isinstance(value, dict) for value in row):
            output.counts["invalidRows"] += 1
        elif None in row:
            output.counts["missingRows"] += 1
        elif groups is not None and row[1] not in groups:
            output.counts["otherGroupRows"] += 1
        else:
            complete.append(row)
    output.counts["usedRows"] = len(complete)
    if output.counts["invalidRows"] or output.counts["missingRows"]:
        output.warn("incomplete-records", "Records with missing or invalid selected values were excluded. Review whether exclusions could bias the result.")
    if output.counts["otherGroupRows"]:
        output.warn("other-groups", "Complete records outside the two selected groups were excluded.")
    return complete


def minimum(records, size, message):
    if len(records) < size:
        raise AnalysisBlocked("insufficient-data", message)


def variation(values, role):
    scale = np.max(np.abs(values))
    if np.ptp(values) <= 1e-13 * scale:
        raise AnalysisBlocked("constant-values", f"{role} needs variation at the precision of the recorded values.")


def normalized(values):
    """Move a common offset out of the calculation and rescale by an exact power of two."""
    origin = float(np.clip(0.0, np.min(values), np.max(values)))
    shifted = values - origin
    peak = float(np.max(np.abs(shifted)))
    scale = math.ldexp(1.0, math.frexp(peak)[1] - 1) if peak else 1.0
    return shifted / scale, origin, scale


def small_sample(output, size):
    if size < 30:
        output.warn("small-sample", "The sample is small. Inspect the distribution and outliers before relying on the interval or test.")


def descriptive(output, rows, columns, _):
    minimum(rows, 1, "Choose a numeric column with at least one available value.")
    x = np.asarray([row[0] for row in rows], dtype=float)
    q1, median, q3 = np.quantile(x, [0.25, 0.5, 0.75], method="linear")
    constant = np.min(x) == np.max(x)
    if constant:
        counts, edges = [len(x)], [float(x[0]), float(x[0])]
    else:
        counts, edges = np.histogram(x, bins=min(10, len(x)))
    values, _, scale = normalized(x)
    output.metrics = {"mean": math.fsum(x) / len(x), "median": float(median), "sd": float(np.std(values, ddof=1) * scale) if len(x) > 1 else None,
                      "min": float(np.min(x)), "max": float(np.max(x)), "q1": float(q1), "q3": float(q3)}
    output.chart = {"type": "histogram", "label": columns[0]["name"], "bins": [
        {"left": float(edges[i]), "right": float(edges[i+1]), "count": int(count)} for i, count in enumerate(counts)]}
    output.assumptions.append("Quartiles use linear interpolation. Standard deviation is the sample standard deviation.")


def category_label(value):
    return ("True" if value else "False") if type(value) is bool else str(value)


def frequency(output, rows, columns, _):
    minimum(rows, 1, "Choose a column with at least one available value.")
    counts = Counter(value for (value,) in rows)
    if len(counts) > 50:
        raise AnalysisBlocked("too-many-levels", "Choose a column with up to 50 distinct values for the frequency table.")
    ordered = sorted(counts, key=lambda value: (-counts[value], category_label(value)))
    points = [{"label": category_label(value), "count": counts[value]} for value in ordered]
    output.metrics = {"distinctValues": len(counts)}
    output.tables = [{"id": "frequency", "title": "Frequencies", "columns": ["Value", "Count", "Share"],
                      "rows": [[point["label"], point["count"], point["count"] / len(rows)] for point in points]}]
    output.chart = {"type": "bar", "label": columns[0]["name"], "categories": points}
    output.assumptions.append("Shares use complete records as the denominator.")


def chi_square(output, rows, _, __):
    minimum(rows, 4, "The contingency table needs at least four complete observations.")
    output.assumptions.append("Each complete row represents one independent observation in one cell. Categories are mutually exclusive.")
    a, b = (sorted(set(values), key=category_label) for values in zip(*rows, strict=True))
    if min(len(a), len(b)) < 2:
        raise AnalysisBlocked("single-level", "Each categorical column needs at least two observed categories.")
    if max(len(a), len(b)) > 20 or len(a) * len(b) > 100:
        raise AnalysisBlocked("too-many-levels", "Choose a contingency table with up to 20 levels per axis and 100 cells.")
    pairs = Counter(map(tuple, rows))
    observed = np.asarray([[pairs[(left, right)] for right in b] for left in a])
    test = stats.chi2_contingency(observed, correction=False)
    row_labels = [category_label(value) for value in a]
    header = ["Category", *[category_label(value) for value in b]]
    output.tables = [
        {"id": "observed", "title": "Observed counts", "columns": header,
         "rows": [[label, *[int(value) for value in line]] for label, line in zip(row_labels, observed, strict=True)]},
        {"id": "expected", "title": "Expected counts", "columns": header,
         "rows": [[label, *[float(value) for value in line]] for label, line in zip(row_labels, test.expected_freq, strict=True)]},
    ]
    if np.min(test.expected_freq) < 1:
        raise AnalysisBlocked("sparse-table", "An expected cell count is below one. Review the categories or gather more observations.")
    if np.any(test.expected_freq < 5):
        output.warn("low-expected-count", "Some expected counts are below five. The asymptotic p-value may be unreliable.")
    output.metrics = {"chiSquare": float(test.statistic), "degreesOfFreedom": int(test.dof), "pValue": float(test.pvalue),
                      "cramersV": float(math.sqrt(test.statistic / (len(rows) * min(len(a)-1, len(b)-1))))}


def t_test(output, rows, _, params):
    small_message = "At least two complete observations per sample or pair are required."
    minimum(rows, 2, small_message)
    method = params["procedure"]
    offset = 0.0
    if method == "welch":
        group_a, group_b = params["groups"]
        a, b = (np.asarray([number for number, group in rows if group == wanted], dtype=float) for wanted in (group_a, group_b))
        minimum(a, 2, small_message)
        minimum(b, 2, small_message)
        variation(np.concatenate([a - a[0], b - b[0]]), "Within-group values")
        small_sample(output, min(len(a), len(b)))
        # Welch's degrees of freedom use squared variances. In raw units these
        # can underflow to zero, silently producing a spurious one degree of freedom.
        values, _, scale = normalized(np.concatenate([a, b]))
        left, right = values[:len(a)], values[len(a):]
        test = stats.ttest_ind(left, right, equal_var=False)
        effect = np.mean(left) - np.mean(right)
        output.tables = [{"id": "groups", "title": "Group summaries", "columns": ["Group", "N", "Mean"],
                          "rows": [[category_label(group_a), len(a), math.fsum(a) / len(a)],
                                   [category_label(group_b), len(b), math.fsum(b) / len(b)]]}]
        output.assumptions.append("The two groups are independent. The estimate subtracts the second group mean from the first.")
    else:
        values = np.asarray(rows, dtype=float)
        paired = method == "paired-t"
        sample = values[:, 0] - values[:, 1] if paired else values[:, 0]
        variation(sample, "Paired differences" if paired else "Sample values")
        small_sample(output, len(sample))
        null_mean = 0 if paired else params["nullMean"]
        values, origin, scale = normalized(sample)
        offset = (float(null_mean) - origin) / scale
        test = stats.ttest_1samp(values, offset)
        effect = np.mean(values) - offset
        output.assumptions.append("Measurements are paired by source row. Differences subtract the second value from the first."
                                  if paired else "The sample contains independent observations; the effect subtracts the comparison mean.")
    output.assumptions.append("Inspect the relevant distributions for strong skew and influential outliers, particularly with small samples.")
    interval = test.confidence_interval(CONFIDENCE)
    output.metrics = {"t": float(test.statistic), "degreesOfFreedom": float(test.df), "pValue": float(test.pvalue),
                      "meanDifference": float(effect * scale), "ciLower": float((interval.low - offset) * scale),
                      "ciUpper": float((interval.high - offset) * scale)}


def scatter(x, y, columns):
    indices = np.linspace(0, len(x)-1, min(len(x), 300), dtype=int)
    return {"type": "scatter", "xLabel": columns[0]["name"], "yLabel": columns[1]["name"],
            "pointsShown": len(indices), "totalPoints": len(x),
            "points": [[float(x[i]), float(y[i])] for i in indices]}


def associations(output, rows, columns, params):
    minimum(rows, 3, "Choose two numeric columns with at least three complete pairs.")
    x, y = np.asarray(rows, dtype=float).T
    variation(x, "The first column")
    variation(y, "The second column")
    small_sample(output, len(x))
    output.assumptions.append("Observations are independent pairs. Inspect linearity and influential points in the scatter plot.")
    output.chart = scatter(x, y, columns)
    x, x_origin, x_scale = normalized(x)
    y, y_origin, y_scale = normalized(y)
    if params["procedure"] == "pearson":
        test = stats.pearsonr(x, y)
        interval = test.confidence_interval(CONFIDENCE)
        output.metrics = {"r": float(test.statistic), "pValue": float(test.pvalue),
                          "ciLower": float(interval.low), "ciUpper": float(interval.high)}
        output.assumptions.append("The standard test uses the normal-theory null distribution. Correlation measures linear association.")
    else:
        fit = stats.linregress(x, y)
        residual = (y - np.mean(y)) - fit.slope * (x - np.mean(x))
        if np.ptp(residual) <= 1e-13 * np.ptp(y):
            raise AnalysisBlocked("no-residual-variation", "The fitted line has no measurable residual variation. The usual regression inference is undefined.")
        degrees = len(x) - 2
        # Compute uncertainty from residuals even when the rounded correlation is ±1.
        residual_sd = float(np.linalg.norm(residual) / math.sqrt(degrees))
        slope_se = residual_sd / float(np.linalg.norm(x - np.mean(x)))
        probability = 2 * stats.t.sf(abs(fit.slope) / slope_se, degrees)
        ratio = y_scale / x_scale
        slope = float(fit.slope * ratio)
        if (not math.isfinite(ratio) or slope_se * ratio < sys.float_info.min
                or (fit.slope != 0 and abs(slope) < sys.float_info.min)):
            raise FloatingPointError("The slope or its uncertainty cannot be expressed reliably in the original units.")
        intercept = math.fsum([y_origin, y_scale * fit.intercept, -slope * x_origin])
        margin = float(stats.t.ppf((1 + CONFIDENCE) / 2, degrees)) * slope_se * ratio
        output.metrics = {"slope": slope, "intercept": intercept, "rSquared": float(fit.rvalue**2),
                          "slopeSE": slope_se * ratio, "pValue": float(probability), "degreesOfFreedom": degrees,
                          "residualSD": residual_sd * y_scale,
                          "ciLower": slope - margin, "ciUpper": slope + margin}
        output.assumptions.append("The slope models the second column as a function of the first. Inference assumes constant residual variance and approximately normal errors.")


HANDLERS = {"descriptive": descriptive, "frequency": frequency, "chi-square": chi_square,
            "welch": t_test, "paired-t": t_test, "one-sample-t": t_test, "pearson": associations, "linear-regression": associations}


def json_bytes(value):
    return json.dumps(value, allow_nan=False, ensure_ascii=True, separators=(",", ":"), sort_keys=True).encode("utf-8")


def execute(payload):
    if len(payload) > MAX_INPUT_BYTES:
        raise BadInput("The analysis input exceeds six MiB. Choose fewer or smaller fields.")
    try:
        job = json.loads(payload.decode("utf-8"), object_pairs_hook=reject_duplicates, parse_constant=reject_literal)
    except (UnicodeError, ValueError, RecursionError) as error:
        raise BadInput("Send a valid UTF-8 JSON job.") from error
    validate_job(job)
    parameters = job["parameters"]
    procedure = parameters["procedure"]
    output = Result(procedure, {"totalRows": len(job["rows"]), "usedRows": 0, "missingRows": 0,
                                "invalidRows": 0, "otherGroupRows": 0})
    output.assumptions.append("Calculations use complete selected records and retain original row pairing.")
    rows = complete_rows(job, output)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", RuntimeWarning)
            HANDLERS[procedure](output, rows, job["columns"], parameters)
            json_bytes(output.data())
    except AnalysisBlocked as error:
        output.blocker = {"code": error.code, "message": str(error)}
    except (RuntimeWarning, FloatingPointError, OverflowError, ValueError):
        output.blocker = {"code": "unreliable-numerics", "message": "The calculation could not produce reliable finite results for these values."}
        output.tables = []
        output.chart = None
    if output.blocker:
        output.metrics = {}
    result = output.data()
    manifest = {"schemaVersion": SCHEMA_VERSION, "runnerVersion": RUNNER_VERSION, "dataset": job["dataset"],
                "parameters": {**parameters, **({"alternative": "two-sided"} if procedure in INFERENTIAL - {"chi-square"} else {}),
                               **({"confidenceLevel": CONFIDENCE} if procedure in INFERENTIAL - {"chi-square"} else {}),
                               **({"continuityCorrection": False} if procedure == "chi-square" else {})},
                "columns": job["columns"], "packages": {"python": platform.python_version(), "numpy": np.__version__, "scipy": scipy.__version__},
                "seed": None, "inputSha256": hashlib.sha256(payload).hexdigest(),
                "runnerSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                "resultSha256": hashlib.sha256(json_bytes(result)).hexdigest()}
    return {"manifest": manifest, "result": result}


def main():
    try:
        output = execute(sys.stdin.buffer.read(MAX_INPUT_BYTES + 1))
    except BadInput as error:
        sys.stdout.buffer.write(json_bytes({"error": {"code": "invalid-input", "message": str(error)}}) + b"\n")
        return 2
    sys.stdout.buffer.write(json_bytes(output) + b"\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
