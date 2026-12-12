/*
 * Numerics for the preference model. Everything here is mirrored line for
 * line in scripts/perihelion/model.py so the browser and the weekly scan
 * produce the same numbers (checked by data/fixtures/model_golden.json).
 * Keep both in step: change one, change the other, regenerate the fixture.
 */

export type Vec = number[]
/** Dense symmetric matrix, row-major. d is small (~20–40). */
export type Mat = number[][]

export function zeros(n: number): Vec {
  return new Array(n).fill(0)
}

export function diag(v: Vec): Mat {
  return v.map((x, i) => v.map((_, j) => (i === j ? x : 0)))
}

export function dot(a: Vec, b: Vec): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export function matVec(M: Mat, v: Vec): Vec {
  return M.map((row) => dot(row, v))
}

/** aᵀ M a */
export function quad(M: Mat, a: Vec): number {
  return dot(a, matVec(M, a))
}

export function sub(a: Vec, b: Vec): Vec {
  return a.map((x, i) => x - b[i])
}

export function cloneMat(M: Mat): Mat {
  return M.map((r) => r.slice())
}

/** Cholesky factor L (lower) of a symmetric positive-definite matrix, with jitter. */
export function cholesky(M: Mat): Mat {
  const n = M.length
  const L: Mat = M.map(() => zeros(n))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = M[i][j]
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k]
      if (i === j) L[i][j] = Math.sqrt(Math.max(s, 1e-12))
      else L[i][j] = s / L[j][j]
    }
  }
  return L
}

/** log det of an SPD matrix via Cholesky. */
export function logDet(M: Mat): number {
  const L = cholesky(M)
  let s = 0
  for (let i = 0; i < L.length; i++) s += 2 * Math.log(L[i][i])
  return s
}

/*
 * erfc with relative error < 1.2e-7 everywhere (Numerical Recipes, 2nd ed.,
 * §6.2, Chebyshev fit). Used instead of a platform erf so TS and Python agree
 * to ~1e-15, and so tail ratios stay accurate (no 1 − Φ cancellation).
 * The fit has the form erfc(z) = t·exp(−z² + P(t)), t = 1/(1 + z/2), z ≥ 0,
 * so the scaled erfcx(z) = exp(z²)·erfc(z) = t·exp(P(t)) comes for free with
 * the same relative accuracy and never underflows.
 */
function erfcPoly(t: number): number {
  return (
    -1.26551223 +
    t *
      (1.00002368 +
        t *
          (0.37409196 +
            t *
              (0.09678418 +
                t *
                  (-0.18628806 +
                    t *
                      (0.27886807 +
                        t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
  )
}

export function erfc(x: number): number {
  const z = Math.abs(x)
  const t = 1 / (1 + 0.5 * z)
  const r = t * Math.exp(-z * z + erfcPoly(t))
  return x >= 0 ? r : 2 - r
}

/** Scaled complementary error function exp(z²)·erfc(z), for z ≥ 0 only. */
export function erfcx(z: number): number {
  const t = 1 / (1 + 0.5 * z)
  return t * Math.exp(erfcPoly(t))
}

/** Standard normal CDF Φ(x). */
export function normCdf(x: number): number {
  return 0.5 * erfc(-x / Math.SQRT2)
}

/** Standard normal pdf φ(x). */
export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI)
}

/** Mills ratio R(a) = (1 − Φ(a))/φ(a) for a ≥ 0, without underflow: √(π/2)·erfcx(a/√2). */
export function millsRatio(a: number): number {
  return Math.sqrt(Math.PI / 2) * erfcx(a / Math.SQRT2)
}

/**
 * Beyond this many sds the one-sided truncated variance 1 − λ(λ − a) loses
 * digits to cancellation (λ ≈ a, and the erfc fit's 1e-7 error is amplified
 * by a²), so it switches to the asymptotic series 1/a² − 6/a⁴ + 50/a⁶ −
 * 518/a⁸ (from λ(a) = a + 1/a − 2/a³ + 10/a⁵ − 74/a⁷ + …; Abramowitz &
 * Stegun 26.2.12). Both are within ~1e-4 relative of the exact value at 10.
 */
export const TAIL_SERIES_FROM = 10

/** E and Var of a standard normal truncated to [a, ∞). */
function stdLower(a: number): { lam: number; varStd: number } {
  if (a < 0) {
    // Mass ≥ ½: plain ratio is exact enough.
    const lam = normPdf(a) / normCdf(-a)
    return { lam, varStd: 1 + a * lam - lam * lam }
  }
  const lam = 1 / millsRatio(a)
  if (a >= TAIL_SERIES_FROM) {
    const u = 1 / (a * a)
    return { lam, varStd: u * (1 + u * (-6 + u * (50 - 518 * u))) }
  }
  return { lam, varStd: 1 - lam * (lam - a) }
}

/** E and Var of a standard normal truncated to [a, b] with 0 ≤ a < b < ∞ (upper tail). */
function stdUpperInterval(a: number, b: number): { lam: number; varStd: number } {
  // Divide numerator and Z = Q(a) − Q(b) by φ(a): no underflow, no cancellation of tails.
  const e = Math.exp(-0.5 * (b - a) * (b + a)) // φ(b)/φ(a)
  const denom = millsRatio(a) - millsRatio(b) * e
  const lam = (1 - e) / denom
  return { lam, varStd: 1 + (a - b * e) / denom - lam * lam }
}

/** E and Var of a standard normal truncated to [a, b] (either end may be ±∞). */
function stdTruncated(a: number, b: number): { lam: number; varStd: number } {
  const loInf = !Number.isFinite(a)
  const hiInf = !Number.isFinite(b)
  if (loInf && hiInf) return { lam: 0, varStd: 1 }
  if (hiInf) return stdLower(a)
  if (loInf) {
    const r = stdLower(-b)
    return { lam: -r.lam, varStd: r.varStd }
  }
  if (a >= 0) return stdUpperInterval(a, b)
  if (b <= 0) {
    const r = stdUpperInterval(-b, -a)
    return { lam: -r.lam, varStd: r.varStd }
  }
  // Straddles 0: Z ≥ Φ(b) − ½ + ½ − Φ(a) has no tail cancellation.
  const Z = normCdf(b) - normCdf(a)
  const pa = normPdf(a)
  const pb = normPdf(b)
  const lam = (pa - pb) / Z
  return { lam, varStd: 1 + (a * pa - b * pb) / Z - lam * lam }
}

/** Smallest truncated variance kept, as a fraction of the untruncated one. */
export const MIN_VAR_FRACTION = 1e-9

/**
 * Mean and variance of Y ~ N(m, S²) truncated to [lo, hi] (either end may be
 * ±Infinity; lo < hi). Tails use the Mills ratio from erfcx and an asymptotic
 * series, so the moments stay finite and accurate however far the interval
 * sits from m (an "impossible" observation still moves the posterior the
 * right way instead of returning NaN or freezing).
 */
export function truncatedMoments(
  m: number,
  S: number,
  lo: number,
  hi: number
): { mean: number; variance: number } {
  const r = stdTruncated((lo - m) / S, (hi - m) / S)
  const varStd = Math.min(1, Math.max(r.varStd, MIN_VAR_FRACTION))
  return { mean: m + S * r.lam, variance: S * S * varStd }
}

/** Seeded PRNG (mulberry32) so weekly picks are stable. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Standard normal draw by Box–Muller from a uniform source. */
export function gaussian(rand: () => number): number {
  const u = Math.max(rand(), 1e-12)
  const v = rand()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** FNV-1a 32-bit hash of a string, for seeds. */
export function fnv1a(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}
