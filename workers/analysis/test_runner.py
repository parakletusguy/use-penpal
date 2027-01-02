import hashlib
import json
import math
import subprocess
import sys
import unittest
from fractions import Fraction
from pathlib import Path
from random import Random

from runner import BadInput, execute, json_bytes


def job(procedure, kinds, rows, **parameters):
    return {"schemaVersion": 1,
            "dataset": {"id": "7ac1c30d-7928-4ef0-9c1f-905bda5b0b19", "revision": 2, "sha256": "a" * 64, "parserVersion": 1},
            "parameters": {"procedure": procedure, "variables": list(range(1, len(kinds) + 1)), **parameters},
            "columns": [{"id": i, "name": f"Column {i}", "type": kind} for i, kind in enumerate(kinds, 1)],
            "rows": rows}


def run(procedure, kinds, rows, **parameters):
    return execute(json_bytes(job(procedure, kinds, rows, **parameters)))["result"]


class RunnerTests(unittest.TestCase):
    def assert_close(self, observed, expected, *, relative=1e-9, absolute=1e-12):
        self.assertTrue(math.isclose(observed, expected, rel_tol=relative, abs_tol=absolute), (observed, expected))

    def test_descriptive_and_frequency_with_explicit_exclusions(self):
        result = run("descriptive", ["number"], [[1], [2], [3], [4], [None], [{"invalid": True}]])
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["counts"], {"totalRows": 6, "usedRows": 4, "missingRows": 1, "invalidRows": 1, "otherGroupRows": 0})
        metrics = result["metrics"]
        self.assertEqual((metrics["mean"], metrics["q1"], metrics["median"], metrics["q3"]), (2.5, 1.75, 2.5, 3.25))
        self.assert_close(metrics["sd"], math.sqrt(5 / 3))
        self.assertEqual(sum(item["count"] for item in result["chart"]["bins"]), 4)
        one = run("descriptive", ["number"], [[12]])
        self.assertIsNone(one["metrics"]["sd"])
        self.assertEqual(one["chart"]["bins"], [{"left": 12, "right": 12, "count": 1}])
        frequency = run("frequency", ["text"], [["North"], ["South"], ["North"], [None]])
        self.assertEqual(frequency["tables"][0]["rows"], [["North", 2, 2 / 3], ["South", 1, 1 / 3]])

    def test_chi_square_and_sparse_table(self):
        rows = [[left, right] for left, right, count in [("A", True, 30), ("A", False, 10),
                ("B", True, 20), ("B", False, 40)] for _ in range(count)]
        result = run("chi-square", ["text", "boolean"], rows)
        self.assertEqual(result["status"], "completed")
        statistic = 50 / 3
        self.assert_close(result["metrics"]["chiSquare"], statistic)
        self.assert_close(result["metrics"]["pValue"], math.erfc(math.sqrt(statistic / 2)))
        self.assertEqual(result["metrics"]["degreesOfFreedom"], 1)
        self.assertEqual(result["tables"][1]["rows"], [["A", 20, 20], ["B", 30, 30]])
        sparse = run("chi-square", ["text", "boolean"], [["A", True]] * 10 + [["B", False]])
        self.assertEqual(sparse["blockedReason"]["code"], "sparse-table")
        self.assertEqual(sparse["metrics"], {})
        self.assertEqual(len(sparse["tables"]), 2)

    def test_welch_paired_and_one_sample_t_tests(self):
        welch = run("welch", ["number", "text"], [[2, "A"], [4, "A"], [6, "A"], [1, "B"], [2, "B"], [3, "B"],
                                                     [20, "Other"], [None, "B"]], groups=["A", "B"])
        self.assertEqual(welch["status"], "completed")
        self.assert_close(welch["metrics"]["t"], 2 / math.sqrt(5 / 3))
        self.assert_close(welch["metrics"]["degreesOfFreedom"], 50 / 17)
        self.assertEqual(welch["counts"]["otherGroupRows"], 1)
        self.assertEqual(welch["counts"]["missingRows"], 1)
        one = run("one-sample-t", ["number"], [[2], [3], [4]], nullMean=1)
        paired = run("paired-t", ["number", "number"], [[4, 3], [6, 4], [9, 6], [None, 7]])
        t = 2 * math.sqrt(3)
        for result in [one, paired]:
            self.assertEqual(result["status"], "completed")
            self.assert_close(result["metrics"]["t"], t)
            self.assert_close(result["metrics"]["pValue"], 1 - t / math.sqrt(t * t + 2))
            self.assert_close(result["metrics"]["meanDifference"], 2)
            self.assert_close((result["metrics"]["ciLower"] + result["metrics"]["ciUpper"]) / 2, 2)

    def test_welch_preserves_inference_and_units_at_different_scales(self):
        def compare(scale):
            rows = [[value * scale, group] for group, sample in [("A", [2, 4, 6]), ("B", [1, 2, 3])] for value in sample]
            return run("welch", ["number", "text"], rows, groups=["A", "B"])

        reference = compare(1)["metrics"]
        for scale in (1e-90, 1e90, 1e-180):
            with self.subTest(scale=scale):
                result = compare(scale)
                self.assertEqual(result["status"], "completed")
                metrics = result["metrics"]
                self.assert_close(metrics["t"], 2 / math.sqrt(5 / 3))
                self.assert_close(metrics["degreesOfFreedom"], 50 / 17)
                self.assert_close(metrics["pValue"], 0.220880840494096)
                for key in ("meanDifference", "ciLower", "ciUpper"):
                    self.assert_close(metrics[key] / scale, reference[key])
                self.assert_close(result["tables"][0]["rows"][0][2] / scale, 4)
                self.assert_close(result["tables"][0]["rows"][1][2] / scale, 2)

    def test_t_intervals_and_spread_preserve_original_units(self):
        values = [0, 0, 0, 0, 1, 2, 3, 4, 5]
        expected = run("one-sample-t", ["number"], [[n] for n in values], nullMean=0)["metrics"]
        for offset, scale in [(1e12, 1), (-1e12, 1), (0, 1e-180)]:
            rows = [[offset + n * scale] for n in values]
            one = run("one-sample-t", ["number"], rows, nullMean=offset)
            paired = run("paired-t", ["number", "number"], [[value, offset] for value, in rows])
            for test in [one, paired]:
                self.assertEqual(test["status"], "completed")
                for key in ("t", "pValue", "degreesOfFreedom"):
                    self.assert_close(test["metrics"][key], expected[key])
                for key in ("meanDifference", "ciLower", "ciUpper"):
                    self.assert_close(test["metrics"][key] / scale, expected[key])
            self.assert_close(run("descriptive", ["number"], rows)["metrics"]["sd"] / scale, math.sqrt(30 / 8))

    def test_regression_preserves_different_units_and_near_perfect_fit_uncertainty(self):
        for sx, sy in [(1e-90, 1e-90), (1e90, 1e90), (1e-90, 1e90), (1e90, 1e-90)]:
            rows = [[x * sx, y * sy] for x, y in [(1, 1), (2, 3), (3, 2), (4, 4)]]
            result = run("linear-regression", ["number", "number"], rows)
            self.assertEqual(result["status"], "completed")
            self.assertEqual(result["chart"]["points"], rows)
            metrics = result["metrics"]
            self.assert_close(metrics["slope"] / (sy / sx), 0.8)
            self.assert_close(metrics["intercept"] / sy, 0.5)
            self.assert_close(metrics["slopeSE"] / (sy / sx), math.sqrt(0.18))
            self.assert_close(metrics["residualSD"] / sy, math.sqrt(0.9))
            self.assert_close(metrics["pValue"], 0.2)
            self.assert_close(run("pearson", ["number", "number"], rows)["metrics"]["r"], 0.8)
        # The residual vector is orthogonal to both the predictor and the intercept.
        delta = 2**-30
        rows = [[i, i + delta * error] for i, error in enumerate([1, -1, -1, 1])]
        metrics = run("linear-regression", ["number", "number"], rows)["metrics"]
        self.assert_close(metrics["slopeSE"] / delta, math.sqrt(2 / 5))
        self.assertLess(metrics["ciLower"], 1)
        self.assertGreater(metrics["ciUpper"], 1)
        for sx, sy in [(1e90, 1e-260), (1e-270, 1e80)]:
            rows = [[x * sx, y * sy] for x, y in [(1, 1), (2, 3), (3, 2), (4, 4)]]
            blocked = run("linear-regression", ["number", "number"], rows)
            self.assertEqual(blocked["blockedReason"]["code"], "unreliable-numerics")
            self.assertEqual(blocked["metrics"], {})

    def test_against_rational_reference_calculations(self):
        # Keep the reference arithmetic independent of the NumPy and SciPy implementations.
        # All base observations are integers and all scale factors are powers of two.
        def mean(values):
            return Fraction(sum(values), len(values))

        def squares(values):
            average = mean(values)
            return sum((value - average)**2 for value in values)

        def variance(values):
            return squares(values) / (len(values) - 1)

        def check(procedure, kinds, rows, expected, **parameters):
            result = run(procedure, kinds, rows, **parameters)
            self.assertEqual(result["status"], "completed")
            for key, value in expected.items():
                with self.subTest(procedure=procedure, metric=key):
                    self.assert_close(result["metrics"][key], value, absolute=0 if value else 1e-12)

        rng = Random(312941)
        for case in range(12):
            n = rng.randint(7, 30)
            a = [rng.randrange(-50, 55) for _ in range(n)]
            b = [rng.randrange(-21, 79) for _ in range(n)]
            c = [rng.randrange(-10, 45) for _ in range(n + 3)]
            differences = [u - v for u, v in zip(a, b, strict=True)]
            cross = sum((u - mean(a)) * (v - mean(b)) for u, v in zip(a, b, strict=True))
            slope = cross / squares(a)
            intercept = mean(b) - slope * mean(a)
            noise = sum((v - slope * u - intercept)**2 for u, v in zip(a, b, strict=True)) / (n - 2)
            g, h = variance(a) / n, variance(c) / len(c)
            welch_df = (g + h)**2 / (g*g / (n - 1) + h*h / (len(c) - 1))
            for power in (0, -610, -298, 298):
                with self.subTest(case=case, power=power):
                    factor = math.ldexp(1.0, power)
                    offset = 2**(30 if power == 298 else 39) if case % 2 else 0
                    x = [(u + offset) * factor for u in a]
                    y = [v * factor for v in b]
                    z = [(u + offset) * factor for u in c]
                    pair = ["number", "number"]
                    rows = [[u, v] for u, v in zip(x, y, strict=True)]
                    check("descriptive", ["number"], [[u] for u in x],
                          {"mean": float(mean(a) + offset) * factor, "sd": math.sqrt(variance(a)) * factor})
                    check("one-sample-t", ["number"], [[u] for u in x],
                          {"t": float(mean(a) - 3) / math.sqrt(variance(a) / n),
                           "meanDifference": float(mean(a) - 3) * factor}, nullMean=(offset + 3) * factor)
                    check("paired-t", pair, [[u * factor, v] for u, v in zip(a, y, strict=True)],
                          {"t": float(mean(differences)) / math.sqrt(variance(differences) / n),
                           "meanDifference": float(mean(differences)) * factor})
                    check("welch", ["number", "text"], [[u, "A"] for u in x] + [[v, "B"] for v in z],
                          {"t": float(mean(a) - mean(c)) / math.sqrt(g + h), "degreesOfFreedom": float(welch_df),
                           "meanDifference": float(mean(a) - mean(c)) * factor}, groups=["A", "B"])
                    check("pearson", pair, rows, {"r": float(cross) / math.sqrt(squares(a) * squares(b))})
                    check("linear-regression", pair, rows,
                          {"slope": float(slope), "intercept": float(intercept - slope * offset) * factor,
                           "residualSD": math.sqrt(noise) * factor, "slopeSE": math.sqrt(noise / squares(a)),
                           "rSquared": float(cross**2 / (squares(a) * squares(b)))})

    def test_pearson_and_degenerate_inputs(self):
        result = run("pearson", ["number", "number"], [[1, 1], [2, 3], [3, 2], [4, 4]])
        self.assertEqual(result["status"], "completed")
        self.assert_close(result["metrics"]["r"], 0.8)
        self.assert_close(result["metrics"]["pValue"], 0.2)
        self.assertEqual(result["chart"]["pointsShown"], 4)
        constant = run("pearson", ["number", "number"], [[1, 3], [1, 7], [1, 8]])
        self.assertEqual(constant["blockedReason"]["code"], "constant-values")
        exact = run("linear-regression", ["number", "number"], [[1, 3], [2, 5], [3, 7], [4, 9]])
        self.assertEqual(exact["blockedReason"]["code"], "no-residual-variation")
        incomplete = run("paired-t", ["number", "number"], [[1, None], [{"invalid": True}, None]])
        self.assertEqual(incomplete["blockedReason"]["code"], "insufficient-data")
        self.assertEqual((incomplete["counts"]["missingRows"], incomplete["counts"]["invalidRows"]), (1, 1))

    def test_nist_norris_regression_reference(self):
        # NIST StRD Norris.dat, predictor x first and response y second.
        # https://www.itl.nist.gov/div898/strd/lls/data/LINKS/DATA/Norris.dat
        rows = [[0.2, 0.1], [337.4, 338.8], [118.2, 118.1], [884.6, 888.0], [10.1, 9.2], [226.5, 228.1],
                [666.3, 668.5], [996.3, 998.5], [448.6, 449.1], [777.0, 778.9], [558.2, 559.2], [0.4, 0.3],
                [0.6, 0.1], [775.5, 778.1], [666.9, 668.8], [338.0, 339.3], [447.5, 448.9], [11.6, 10.8],
                [556.0, 557.7], [228.1, 228.3], [995.8, 998.0], [887.6, 888.8], [120.2, 119.6], [0.3, 0.3],
                [0.3, 0.6], [556.8, 557.6], [339.1, 339.3], [887.2, 888.0], [999.0, 998.5], [779.0, 778.9],
                [11.1, 10.2], [118.3, 117.6], [229.2, 228.9], [669.1, 668.4], [448.9, 449.2], [0.5, 0.2]]
        result = run("linear-regression", ["number", "number"], rows)
        self.assertEqual(result["status"], "completed")
        measures = result["metrics"]
        for key, expected in {"slope": 1.00211681802045, "intercept": -0.262323073774029, "slopeSE": 0.000429796848199937,
                              "rSquared": 0.999993745883712, "residualSD": 0.884796396144373}.items():
            self.assert_close(measures[key], expected)
        self.assertEqual(measures["degreesOfFreedom"], 34)

    def test_input_and_artifact_integrity(self):
        raw = json_bytes(job("descriptive", ["number"], [[1], [2], [3]]))
        result = execute(raw)
        self.assertEqual(result, execute(raw))
        manifest = result["manifest"]
        script = Path(__file__).with_name("runner.py")
        self.assertEqual(manifest["inputSha256"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(manifest["resultSha256"], hashlib.sha256(json_bytes(result["result"])).hexdigest())
        self.assertEqual(manifest["runnerSha256"], hashlib.sha256(script.read_bytes()).hexdigest())
        self.assertEqual(manifest["dataset"]["revision"], 2)
        self.assertIsNone(manifest["seed"])
        self.assertTrue(manifest["packages"]["scipy"])
        with self.assertRaises(BadInput):
            execute(json_bytes(job("descriptive", ["text"], [["text"]])))
        with self.assertRaises(BadInput):
            execute(json_bytes(job("descriptive", ["number"], [[True]])))
        with self.assertRaises(BadInput):
            execute(b'{"schemaVersion":1,"schemaVersion":1}')
        with self.assertRaises(BadInput):
            execute(b" " * (6 * 1024 * 1024 + 1))
        with self.assertRaises(BadInput):
            execute(json_bytes(job("frequency", ["text"], [["test"]] * 10_001)))
        process = subprocess.run([sys.executable, "-B", str(script)], input=raw, capture_output=True, check=True, timeout=30)
        self.assertEqual(json.loads(process.stdout), result)
        denied = subprocess.run([sys.executable, "-B", str(script)], input=b"null", capture_output=True, timeout=30)
        self.assertEqual(denied.returncode, 2)
        self.assertEqual(json.loads(denied.stdout)["error"]["code"], "invalid-input")


if __name__ == "__main__":
    unittest.main()
