/*
 * Active learning primitives: how much a question would teach the model.
 *
 * For a linear-Gaussian observation y = aᵀw + ε, ε ~ N(0, s²), the expected
 * entropy reduction of w is ½·log(1 + aᵀΣa / s²) (Lindley 1956; MacKay 1992).
 * For a binary probit answer the right quantity is the mutual information
 * between the answer and w, approximated in closed form by BALD (Houlsby,
 * Huszár, Ghahramani & Lengyel 2011): it is high only when the model is both
 * uncertain about the answer and expects the answer to move w.
 *
 * Batches: greedy selection is within (1 − 1/e) of the best batch when the
 * objective is the exact mutual information between w and a set of
 * observations that are conditionally independent given w, which is
 * submodular (Krause & Guestrin 2005, UAI). For linear-Gaussian
 * observations that MI is the log-det gain and is exact here. For probit
 * answers we score each pick by BALD and condition on earlier picks with an
 * outcome-independent Gaussian (ADF-style) covariance fantasy, so the batch
 * objective only approximates that MI and the bound holds only approximately.
 */
import { type Mat, type Vec, cloneMat, dot, matVec, normCdf, quad } from "./math"
import type { Posterior } from "./posterior"

const C2 = (Math.PI * Math.LN2) / 2 // C² in Houlsby et al.'s approximation

function h2(p: number): number {
  if (p <= 0 || p >= 1) return 0
  return -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p))
}

/** Expected information (bits) from a Gaussian observation of aᵀw with noise sd s. */
export function gaussianInfoBits(cov: Mat, a: Vec, s: number): number {
  return 0.5 * Math.log2(1 + Math.max(0, quad(cov, a)) / (s * s))
}

/**
 * BALD (bits) for a binary probit answer P(yes) = Φ((aᵀw − t)/s), given the
 * predictive mean m = aᵀμ − t and variance v = aᵀΣa.
 */
export function baldBits(m: number, v: number, s: number): number {
  const mm = m / s
  const vv = v / (s * s)
  const p = normCdf(mm / Math.sqrt(1 + vv))
  const expectedH = Math.sqrt(C2 / (vv + C2)) * Math.exp(-(mm * mm) / (2 * (vv + C2)))
  return Math.max(0, h2(p) - expectedH)
}

/** Covariance after a Gaussian-approximate observation of aᵀw (outcome-independent). */
export function fantasize(cov: Mat, a: Vec, s: number): Mat {
  const Sa = matVec(cov, a)
  const v = dot(a, Sa)
  const k = 1 / (v + s * s)
  const out = cloneMat(cov)
  // Symmetric by construction (one product per pair), as in updateLinear.
  for (let i = 0; i < Sa.length; i++) {
    const ki = k * Sa[i]
    for (let j = i; j < Sa.length; j++) {
      const c = out[i][j] - ki * Sa[j]
      out[i][j] = c
      out[j][i] = c
    }
  }
  return out
}

export interface Question<T> {
  item: T
  /** Direction observed: x for a book, x_a − x_b for a pair. */
  a: Vec
  /** Offset so that m = aᵀμ − offset is centred on the decision boundary. */
  offset: number
  /** Noise sd of the answer. */
  s: number
}

export interface Scored<T> {
  item: T
  bits: number
}

/**
 * Greedy batch of k questions by BALD under fantasised updates. `post` is not
 * modified. Ties keep input order, so callers can pre-sort by a tiebreak.
 */
export function greedyBatch<T>(post: Posterior, questions: Question<T>[], k: number): Scored<T>[] {
  let cov = post.cov
  const pool = [...questions]
  const out: Scored<T>[] = []
  while (out.length < k && pool.length) {
    let best = -1
    let bestBits = -Infinity
    for (let i = 0; i < pool.length; i++) {
      const q = pool[i]
      const bits = baldBits(dot(q.a, post.mean) - q.offset, Math.max(0, quad(cov, q.a)), q.s)
      if (bits > bestBits + 1e-12) {
        best = i
        bestBits = bits
      }
    }
    const [q] = pool.splice(best, 1)
    out.push({ item: q.item, bits: bestBits })
    cov = fantasize(cov, q.a, q.s)
  }
  return out
}
