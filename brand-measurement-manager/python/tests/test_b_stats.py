import math, unittest
import numpy as np
from bmm import stats


class BootstrapTests(unittest.TestCase):
    def test_deterministic_and_covers_mean(self):
        v = np.random.default_rng(1).normal(10, 2, 400)
        a, b = stats.bootstrap_ci(v), stats.bootstrap_ci(v)
        self.assertEqual(a, b)
        self.assertLess(a[0], v.mean()); self.assertGreater(a[1], v.mean())
        # the half-width is close to 1.96 * s / sqrt(n)
        self.assertAlmostEqual((a[1] - a[0]) / 2, 1.96 * v.std(ddof=1) / math.sqrt(len(v)), delta=0.03)
        self.assertNotEqual(a, stats.bootstrap_ci(v, seed=8))

    def test_ratio_of_pairs(self):
        pairs = [(2, 100), (4, 100), (3, 100), (5, 100), (1, 100), (3, 100)]
        lo, hi = stats.bootstrap_ci(pairs, stat="ratio")
        self.assertLess(lo, 0.03); self.assertGreater(hi, 0.03)
        self.assertGreaterEqual(lo, 0.01); self.assertLessEqual(hi, 0.05)

    def test_too_few(self):
        self.assertEqual(stats.bootstrap_ci([1.0]), (None, None))
        self.assertEqual(stats.bootstrap_ci([]), (None, None))
        self.assertEqual(stats.bootstrap_ci([(1, 0), (2, 0)], stat="ratio"), (None, None))

    def test_median_sum_callable(self):
        v = [1, 2, 3, 4, 100]
        lo, hi = stats.bootstrap_ci(v, stat="median")
        self.assertGreaterEqual(lo, 1); self.assertLessEqual(hi, 100)
        lo, hi = stats.bootstrap_ci(v, stat=lambda m: m.max(axis=1))
        self.assertEqual(hi, 100)
        with self.assertRaises(ValueError):
            stats.bootstrap_ci(v, stat="mode")


class DeltaTests(unittest.TestCase):
    def test_significant_shift(self):
        r = np.random.default_rng(2)
        d = stats.delta_ci(r.normal(10, 1, 200), r.normal(12, 1, 200))
        self.assertAlmostEqual(d["delta"], 2, delta=0.3)
        self.assertTrue(d["significant"]); self.assertGreater(d["low"], 0)

    def test_noise_is_not_significant(self):
        r = np.random.default_rng(3)
        d = stats.delta_ci(r.normal(10, 3, 40), r.normal(10, 3, 40))
        self.assertFalse(d["significant"]); self.assertLess(d["low"], 0); self.assertGreater(d["high"], 0)

    def test_relative_ratio(self):
        a = [(100.0, 10.0)] * 30   # CPA 10 every day
        b = [(150.0, 10.0)] * 30   # CPA 15
        d = stats.delta_ci(a, b, stat="ratio", relative=True)
        self.assertAlmostEqual(d["delta"], 0.5); self.assertAlmostEqual(d["low"], 0.5); self.assertTrue(d["significant"])

    def test_missing(self):
        self.assertIsNone(stats.delta_ci([], [1, 2])["delta"])
        d = stats.delta_ci([1.0], [2.0, 3.0])
        self.assertEqual(d["delta"], 1.5); self.assertIsNone(d["significant"])


class RobustZTests(unittest.TestCase):
    def test_outlier(self):
        z = stats.robust_z([10, 11, 9, 10, 10, 11, 9, 50])
        self.assertGreater(z[-1], 10); self.assertTrue(all(abs(v) < 2 for v in z[:-1]))

    def test_hand_value(self):
        # median 3, MAD 1 → z = 0.6745 * (x - 3)
        z = stats.robust_z([1, 2, 3, 4, 5])
        self.assertAlmostEqual(z[0], -1.349, places=3); self.assertAlmostEqual(z[2], 0)

    def test_constant_and_nan(self):
        self.assertTrue(np.all(stats.robust_z([5, 5, 5]) == 0))
        z = stats.robust_z([1, float("nan"), 3])
        self.assertTrue(np.isnan(z[1])); self.assertFalse(np.isnan(z[0]))
        z = stats.robust_z([0, 0, 0, 0, 8])  # MAD 0 → mean absolute deviation
        self.assertGreater(z[-1], 3)


class StlTests(unittest.TestCase):
    def test_recovers_components(self):
        t = np.arange(84)
        season = np.tile([3, 1, 0, -1, -2, -1, 0], 12)
        x = 100 + 0.5 * t + season
        d = stats.stl_like(x, period=7)
        mid = slice(7, 77)
        self.assertTrue(np.allclose(d["trend"][mid], (100 + 0.5 * t)[mid], atol=1e-6))
        self.assertTrue(np.allclose(d["seasonal"][:7], [3, 1, 0, -1, -2, -1, 0], atol=0.05))
        self.assertTrue(np.allclose(d["resid"][mid], 0, atol=0.05))

    def test_spike_lands_in_residual(self):
        x = np.tile([10.0, 12, 11, 9, 8, 9, 10], 8)
        x[30] += 40
        d = stats.stl_like(x, period=7)
        z = stats.robust_z(d["resid"])
        self.assertEqual(int(np.nanargmax(np.abs(z))), 30); self.assertGreater(d["resid"][30], 30)

    def test_short_and_empty(self):
        self.assertEqual(stats.stl_like([]), {"trend": [], "seasonal": [], "resid": []})
        d = stats.stl_like([1, 2, 3], period=7)
        self.assertEqual(len(d["trend"]), 3); self.assertTrue(np.all(d["seasonal"] == 0))


class PowerTests(unittest.TestCase):
    def test_textbook(self):
        # 10% → 12% at alpha 0.05, power 0.8: 3,841 per arm (pooled-variance formula)
        self.assertEqual(stats.power_two_proportions(0.10, 0.20), 3841)

    def test_monotone_and_invalid(self):
        self.assertGreater(stats.power_two_proportions(0.05, 0.1), stats.power_two_proportions(0.05, 0.2))
        self.assertGreater(stats.power_two_proportions(0.05, 0.2, power=0.9), stats.power_two_proportions(0.05, 0.2))
        for bad in [(0, 0.2), (1, 0.2), (0.5, 0), (0.6, 1.0), (None, 0.1)]:
            self.assertIsNone(stats.power_two_proportions(*bad))


class CurveTests(unittest.TestCase):
    def test_hill(self):
        self.assertAlmostEqual(stats.hill(100, 1000, 100, 2), 500)       # half saturation at k
        self.assertEqual(stats.hill(0, 1000, 100, 2), 0)
        y = stats.hill([50, 100, 1e9], 1000, 100, 1)
        self.assertAlmostEqual(y[0], 1000 * 50 / 150); self.assertAlmostEqual(y[2], 1000, places=2)

    def test_adstock(self):
        self.assertTrue(np.allclose(stats.adstock([100, 0, 0, 0], 0.5), [100, 50, 25, 12.5]))
        self.assertTrue(np.allclose(stats.adstock([1, 1, 1], 0), [1, 1, 1]))
        with self.assertRaises(ValueError):
            stats.adstock([1], 1.0)


class PiecewiseTests(unittest.TestCase):
    def test_finds_break(self):
        x = np.arange(0, 20, dtype=float)
        y = np.where(x <= 8, 2.0, 2.0 - 0.15 * (x - 8))
        r = stats.piecewise_break(x, y)
        self.assertAlmostEqual(r["break_x"], 8); self.assertAlmostEqual(r["slope_before"], 0, places=6)
        self.assertAlmostEqual(r["slope_after"], -0.15, places=6); self.assertAlmostEqual(r["r2"], 1, places=6)

    def test_straight_line_and_small(self):
        r = stats.piecewise_break([1, 2, 3, 4], [2, 4, 6, 8])
        self.assertIsNone(r["break_x"]); self.assertAlmostEqual(r["slope_before"], 2); self.assertAlmostEqual(r["slope_after"], 2)
        self.assertIsNone(stats.piecewise_break([1, 2], [1, 2])["slope_before"])
        self.assertIsNone(stats.piecewise_break([1, 1, 1], [1, 2, 3])["slope_before"])

    def test_noisy(self):
        r = np.random.default_rng(5)
        x = np.linspace(1, 12, 60)
        y = np.where(x < 5, 1.5, 1.5 - 0.1 * (x - 5)) + r.normal(0, 0.02, 60)
        f = stats.piecewise_break(x, y)
        self.assertAlmostEqual(f["break_x"], 5, delta=0.8); self.assertLess(f["slope_after"], -0.08); self.assertGreater(f["r2"], 0.95)


class QuantileAndProportionTests(unittest.TestCase):
    def test_quantiles(self):
        self.assertEqual(stats.quantile_cuts([1, 2, 3, 4, 5], [0, 0.5, 1]), [1.0, 3.0, 5.0])
        self.assertEqual(stats.quantile_cuts([float("nan")], [0.5]), [None])

    def test_wilson(self):
        lo, hi = stats.proportion_ci(50, 100)
        self.assertAlmostEqual(lo, 0.4038, places=3); self.assertAlmostEqual(hi, 0.5962, places=3)
        self.assertEqual(stats.proportion_ci(0, 0), (None, None))
        lo, hi = stats.proportion_ci(0, 20)
        self.assertEqual(lo, 0.0); self.assertGreater(hi, 0.1)


if __name__ == "__main__":
    unittest.main()
