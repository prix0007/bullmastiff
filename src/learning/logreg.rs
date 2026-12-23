//! L2-regularised logistic regression over the 8 matching features, in pure Rust.
//!
//! Deterministic by construction: the weights start at zero, training is full-batch gradient
//! descent with a fixed learning rate and an iteration cap, and the examples are summed in a
//! canonical order (by label, then feature values), so the same events give bit-identical weights
//! whatever order they arrive in. Training stops early once every gradient component is below
//! the tolerance (the convergence test), which is itself deterministic.

use crate::learning::feedback::Example;
use serde::{Deserialize, Serialize};

/// L2 strength (on the 8 weights, not the bias).
pub const LAMBDA: f64 = 0.01;
/// Gradient descent step. Features are in [0, 1], so the loss's curvature is at most
/// 0.25 * 9 and any step below 0.88 is stable.
pub const LEARNING_RATE: f64 = 0.5;
/// Iteration cap.
pub const MAX_ITERATIONS: usize = 4000;
/// Converged when every gradient component is at most this.
pub const TOLERANCE: f64 = 1e-6;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TrainConfig {
    pub lambda: f64,
    pub learning_rate: f64,
    pub max_iterations: usize,
    pub tolerance: f64,
}

impl Default for TrainConfig {
    fn default() -> Self {
        TrainConfig { lambda: LAMBDA, learning_rate: LEARNING_RATE, max_iterations: MAX_ITERATIONS, tolerance: TOLERANCE }
    }
}

/// A learned model: one weight per feature (in `feedback::FEATURES` order) and a bias.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Model {
    pub weights: [f64; 8],
    pub bias: f64,
}

impl Model {
    /// The starting point: every weight and the bias 0.
    pub fn zero() -> Model {
        Model { weights: [0.0; 8], bias: 0.0 }
    }

    /// `bias + w . x`.
    pub fn logit(&self, x: &[f64; 8]) -> f64 {
        self.bias + self.weights.iter().zip(x).map(|(w, v)| w * v).sum::<f64>()
    }

    /// The predicted chance the user wants this listing.
    pub fn probability(&self, x: &[f64; 8]) -> f64 {
        sigmoid(self.logit(x))
    }

    /// The 0-100 score: probability x 100, rounded to one decimal, always in [0, 100].
    pub fn score(&self, x: &[f64; 8]) -> f64 {
        let p = self.probability(x);
        if p.is_nan() {
            return 0.0;
        }
        ((1000.0 * p).round() / 10.0).clamp(0.0, 100.0)
    }

    /// Every weight and the bias are finite numbers.
    pub fn is_finite(&self) -> bool {
        self.bias.is_finite() && self.weights.iter().all(|w| w.is_finite())
    }
}

/// The logistic function, stable for large |z|.
pub fn sigmoid(z: f64) -> f64 {
    if z >= 0.0 {
        1.0 / (1.0 + (-z).exp())
    } else {
        let e = z.exp();
        e / (1.0 + e)
    }
}

/// The loss gradient with respect to each weight and the bias.
#[derive(Clone, Debug, PartialEq)]
pub struct Gradient {
    pub weights: [f64; 8],
    pub bias: f64,
}

impl Gradient {
    /// The largest absolute component.
    pub fn max_abs(&self) -> f64 {
        self.weights.iter().chain(std::iter::once(&self.bias)).fold(0.0, |m, v| m.max(v.abs()))
    }
}

/// Mean log loss plus `lambda / 2 * |w|^2` (the bias is not regularised).
pub fn loss(m: &Model, examples: &[Example], lambda: f64) -> f64 {
    let l2 = lambda / 2.0 * m.weights.iter().map(|w| w * w).sum::<f64>();
    if examples.is_empty() {
        return l2;
    }
    // log(1 + e^z) - y z, computed without overflow.
    let total: f64 = examples
        .iter()
        .map(|e| {
            let z = m.logit(&e.features);
            let softplus = if z > 0.0 { z + (-z).exp().ln_1p() } else { z.exp().ln_1p() };
            softplus - if e.positive { z } else { 0.0 }
        })
        .sum();
    total / examples.len() as f64 + l2
}

/// The gradient of [`loss`].
pub fn gradient(m: &Model, examples: &[Example], lambda: f64) -> Gradient {
    let mut g = Gradient { weights: [0.0; 8], bias: 0.0 };
    for e in examples {
        let r = m.probability(&e.features) - if e.positive { 1.0 } else { 0.0 };
        for (gw, x) in g.weights.iter_mut().zip(&e.features) {
            *gw += r * x;
        }
        g.bias += r;
    }
    let n = examples.len().max(1) as f64;
    for (gw, w) in g.weights.iter_mut().zip(&m.weights) {
        *gw = *gw / n + lambda * w;
    }
    g.bias /= n;
    g
}

#[derive(Clone, Debug, PartialEq)]
pub struct Trained {
    pub model: Model,
    /// Gradient steps taken.
    pub iterations: usize,
    /// True when the gradient fell below the tolerance before the cap.
    pub converged: bool,
}

/// Train from zero by full-batch gradient descent.
pub fn train(examples: &[Example], cfg: &TrainConfig) -> Trained {
    // A canonical order, so floating-point sums never depend on the order events arrive in.
    let mut data = examples.to_vec();
    data.sort_by(|a, b| a.positive.cmp(&b.positive).then_with(|| a.features.iter().map(|v| v.to_bits()).cmp(b.features.iter().map(|v| v.to_bits()))));
    let mut model = Model::zero();
    if data.is_empty() {
        return Trained { model, iterations: 0, converged: true };
    }
    for i in 0..cfg.max_iterations {
        let g = gradient(&model, &data, cfg.lambda);
        if g.max_abs() <= cfg.tolerance {
            return Trained { model, iterations: i, converged: true };
        }
        for (w, gw) in model.weights.iter_mut().zip(&g.weights) {
            *w -= cfg.learning_rate * gw;
        }
        model.bias -= cfg.learning_rate * g.bias;
        if !model.is_finite() {
            return Trained { model, iterations: i + 1, converged: false };
        }
    }
    let converged = gradient(&model, &data, cfg.lambda).max_abs() <= cfg.tolerance;
    Trained { model, iterations: cfg.max_iterations, converged }
}
