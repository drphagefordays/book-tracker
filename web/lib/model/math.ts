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
 * to the last bit, and so tail ratios stay accurate (no 1 − Φ cancellation).
 */
export function erfc(x: number): number {
  const z = Math.abs(x)
  const t = 1 / (1 + 0.5 * z)
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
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
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
    )
  return x >= 0 ? r : 2 - r
}

/** Standard normal CDF Φ(x). */
export function normCdf(x: number): number {
  return 0.5 * erfc(-x / Math.SQRT2)
}

/** Standard normal pdf φ(x). */
export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI)
}

/**
 * Mean and variance of Y ~ N(m, S²) truncated to [lo, hi] (either end may be
 * ±Infinity). One-sided cases use the inverse Mills ratio computed from erfc,
 * so they stay accurate deep in the tail.
 */
export function truncatedMoments(
  m: number,
  S: number,
  lo: number,
  hi: number
): { mean: number; variance: number } {
  const a = (lo - m) / S
  const b = (hi - m) / S
  let lam: number // E[std normal | in range]
  let varStd: number
  if (!Number.isFinite(lo) && !Number.isFinite(hi)) {
    return { mean: m, variance: S * S }
  } else if (!Number.isFinite(hi)) {
    // Lower bound only: E = φ(a)/Φc(a)
    const tail = Math.max(normCdf(-a), 1e-300)
    lam = normPdf(a) / tail
    varStd = 1 + a * lam - lam * lam
  } else if (!Number.isFinite(lo)) {
    const tail = Math.max(normCdf(b), 1e-300)
    lam = -normPdf(b) / tail
    varStd = 1 - b * (-lam) - lam * lam
  } else {
    const Z = Math.max(normCdf(b) - normCdf(a), 1e-300)
    const pa = normPdf(a)
    const pb = normPdf(b)
    lam = (pa - pb) / Z
    varStd = 1 + (a * pa - b * pb) / Z - lam * lam
  }
  varStd = Math.min(1, Math.max(varStd, 1e-9))
  return { mean: m + S * lam, variance: S * S * varStd }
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
