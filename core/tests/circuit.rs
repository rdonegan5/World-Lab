//! Lumped circuits (MNA) against exact answers: a divider, RC charging, the source-free RLC in all three
//! dampings, the series-RLC resonance in AC, a diode in series with a resistor (Lambert W), a switch, a
//! half-wave rectifier, and the observed order of the two integrators.

use worldsim_core::circuit::{exact, run_text, Method, RunOptions, RunOut, VT27};

fn run(text: &str) -> RunOut {
    let r = run_text(text, &RunOptions::default());
    assert!(r.error.is_none(), "{:?}", r.error);
    r
}

fn run_with(text: &str, method: Method, hscale: f64) -> RunOut {
    let r = run_text(text, &RunOptions { method, hscale });
    assert!(r.error.is_none(), "{:?}", r.error);
    r
}

fn sig(r: &RunOut, name: &str) -> usize {
    r.circuit.as_ref().unwrap().signal_names().iter().position(|n| n == name).unwrap_or_else(|| panic!("no signal {name}"))
}

fn op(r: &RunOut, name: &str) -> f64 {
    r.op.as_ref().unwrap()[sig(r, name)]
}

/// max |y(t) − f(t)| over the transient
fn tran_err(r: &RunOut, name: &str, f: impl Fn(f64) -> f64) -> f64 {
    let k = sig(r, name);
    let t = r.tran.as_ref().unwrap();
    t.t.iter().zip(&t.y).map(|(&tt, y)| (y[k] - f(tt)).abs()).fold(0.0, f64::max)
}

#[test]
fn divider_and_kirchhoff() {
    let r = run("divider\nV1 in 0 12\nR1 in out 3k\nR2 out 0 1k\nR3 out 0 1k\n.op");
    // R2 ∥ R3 = 500 Ω: out = 12·500/3500
    let want = 12.0 * 500.0 / 3500.0;
    assert!((op(&r, "v(out)") / want - 1.0).abs() < 1e-9, "{}", op(&r, "v(out)"));
    // the source's current (into its + terminal) is minus what it delivers
    let i = op(&r, "i(v1)");
    assert!((i + 12.0 / 3500.0).abs() < 1e-12, "{i}");
    assert!((op(&r, "i(r1)") - op(&r, "i(r2)") - op(&r, "i(r3)")).abs() < 1e-15, "KCL at out");
}

#[test]
fn inductor_is_a_short_and_capacitor_open_at_dc() {
    let r = run("dc\nV1 a 0 10\nR1 a b 100\nL1 b 0 1m\nC1 a 0 1u\n.op");
    assert!((op(&r, "i(l1)") - 0.1).abs() < 1e-12);
    assert!(op(&r, "v(b)").abs() < 1e-12);
    assert_eq!(op(&r, "i(c1)"), 0.0);
}

#[test]
fn rc_charge_matches_the_exponential_and_converges_at_order_2() {
    let (v, rr, c) = (5.0, 1e3, 1e-6);
    let net = "rc\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 1u IC=0\n.tran 20u 5m UIC";
    let f = |t: f64| exact::rc_step(v, rr, c, 0.0, t);
    let e: Vec<f64> = [1.0, 0.5, 0.25].iter().map(|&s| tran_err(&run_with(net, Method::Trap, s), "v(out)", f)).collect();
    let p = (e[1] / e[2]).log2();
    assert!(e[0] < 2e-3 * v, "trapezoidal error {}", e[0]);
    assert!((p - 2.0).abs() < 0.15, "trapezoidal order {p} ({e:?})");
    let eb: Vec<f64> = [1.0, 0.5, 0.25].iter().map(|&s| tran_err(&run_with(net, Method::Be, s), "v(out)", f)).collect();
    let pb = (eb[1] / eb[2]).log2();
    assert!((pb - 1.0).abs() < 0.15, "backward Euler order {pb} ({eb:?})");
    // t = 0 is the initial condition, the end is nearly full
    let r = run(net);
    let t = r.tran.as_ref().unwrap();
    let k = sig(&r, "v(out)");
    assert_eq!(t.t[0], 0.0);
    assert!(t.y[0][k].abs() < 1e-9, "starts empty: {}", t.y[0][k]);
    assert!((t.t[t.t.len() - 1] - 5e-3).abs() < 1e-15);
    // the capacitor current is C dv/dt: i(0+) ≈ V/R
    let ic = sig(&r, "i(c1)");
    assert!((t.y[1][ic] / (v / rr) - 1.0).abs() < 0.03, "{}", t.y[1][ic]);
}

#[test]
fn rc_from_a_pulse_without_uic_starts_at_the_operating_point() {
    // the source is 0 until 1 ms, so the op point is 0 V; then an ideal step to 5 V
    let r = run("rc pulse\nV1 in 0 PULSE(0 5 1m 0 0 1 2)\nR1 in out 1k\nC1 out 0 1u\n.tran 10u 6m");
    let e = tran_err(&r, "v(out)", |t| if t <= 1e-3 { 0.0 } else { exact::rc_step(5.0, 1e3, 1e-6, 0.0, t - 1e-3) });
    assert!(e < 5e-4, "{e}");
    assert!(r.tran.as_ref().unwrap().t.iter().any(|&t| (t - 1e-3).abs() < 1e-15), "lands on the corner");
}

#[test]
fn current_source_charges_rc() {
    let r = run("i rc\nI1 0 a 2m\nR1 a 0 1k\nC1 a 0 1u\n.tran 10u 5m UIC");
    let e = tran_err(&r, "v(a)", |t| 2.0 * (1.0 - (-t / 1e-3).exp()));
    assert!(e < 1e-4, "{e}");
}

fn rlc_case(rr: f64, l: f64, c: f64, h: &str, tstop: &str) -> (f64, f64) {
    // C charged to 10 V discharging through L and R
    let net = format!("ring\nC1 a 0 {c} IC=10\nL1 a b {l} IC=0\nR1 b 0 {rr}\n.tran {h} {tstop} UIC");
    let f = |t: f64| exact::rlc_free(rr, l, c, 10.0, 0.0, t);
    let e: Vec<f64> = [1.0, 0.5, 0.25].iter().map(|&s| tran_err(&run_with(&net, Method::Trap, s), "v(a)", f)).collect();
    (e[0], (e[1] / e[2]).log2())
}

#[test]
fn rlc_ring_down_all_dampings() {
    // underdamped: R = 10 Ω, L = 10 mH, C = 1 µF → ω0 = 10⁴, α = 500 (ζ = 0.05)
    let (e, p) = rlc_case(10.0, 10e-3, 1e-6, "2u", "5m");
    assert!(e < 0.02, "underdamped error {e} V");
    assert!((p - 2.0).abs() < 0.15, "underdamped order {p}");
    // critically damped: R = 2√(L/C) = 200 Ω
    let (e, p) = rlc_case(200.0, 10e-3, 1e-6, "2u", "2m");
    assert!(e < 5e-3, "critical error {e}");
    assert!((p - 2.0).abs() < 0.2, "critical order {p}");
    // overdamped
    let (e, p) = rlc_case(1000.0, 10e-3, 1e-6, "2u", "5m");
    assert!(e < 5e-3, "overdamped error {e}");
    assert!((p - 2.0).abs() < 0.2, "overdamped order {p}");
}

#[test]
fn rlc_energy_is_lost_only_in_the_resistor() {
    // ½Cv² + ½Li² at the end + ∫ R i² dt = ½·C·10² at the start
    let r = run("ring\nC1 a 0 1u IC=10\nL1 a b 10m IC=0\nR1 b 0 10\n.tran 1u 3m UIC");
    let t = r.tran.as_ref().unwrap();
    let (kv, ki) = (sig(&r, "v(a)"), sig(&r, "i(l1)"));
    let mut lost = 0.0;
    for k in 1..t.t.len() {
        let (i0, i1) = (t.y[k - 1][ki], t.y[k][ki]);
        lost += 10.0 * 0.5 * (i0 * i0 + i1 * i1) * (t.t[k] - t.t[k - 1]);
    }
    let last = &t.y[t.y.len() - 1];
    let stored = 0.5 * 1e-6 * last[kv] * last[kv] + 0.5 * 10e-3 * last[ki] * last[ki];
    let e0 = 0.5 * 1e-6 * 100.0;
    assert!(((stored + lost) / e0 - 1.0).abs() < 1e-3, "{} + {} vs {}", stored, lost, e0);
}

#[test]
fn series_rlc_resonance_in_ac() {
    let (rr, l, c) = (50.0, 10e-3, 100e-9);
    let r = run("bandpass\nV1 in 0 AC 1\nL1 in a 10m\nC1 a out 100n\nR1 out 0 50\n.ac dec 50 100 100k");
    let a = r.ac.as_ref().unwrap();
    let k = sig(&r, "v(out)");
    let mut worst: f64 = 0.0;
    let mut wphase: f64 = 0.0;
    let (mut fpk, mut mpk) = (0.0, 0.0);
    for (j, &f) in a.f.iter().enumerate() {
        let (re, im) = (a.re[j][k], a.im[j][k]);
        let (m, ph) = exact::rlc_bandpass(rr, l, c, f);
        worst = worst.max((re.hypot(im) - m).abs());
        wphase = wphase.max((im.atan2(re).to_degrees() - ph).abs());
        if re.hypot(im) > mpk {
            mpk = re.hypot(im);
            fpk = f;
        }
    }
    assert!(worst < 1e-9, "|H| error {worst}");
    assert!(wphase < 1e-7, "phase error {wphase}°");
    let f0 = exact::resonance(l, c);
    assert!((fpk / f0 - 1.0).abs() < 0.024, "peak {fpk} vs f0 {f0} (50 points a decade)");
    assert!((a.f[0] - 100.0).abs() < 1e-9 && (a.f[a.f.len() - 1] - 1e5).abs() < 1e-6 && a.f.len() == 151);
}

#[test]
fn diode_in_series_matches_lambert_w() {
    for (v, rr, is, n) in [(5.0, 1e3, 1e-14, 1.0), (1.0, 100.0, 1e-12, 1.8), (0.3, 1e4, 1e-9, 1.0), (20.0, 10.0, 2.5e-9, 1.75), (-5.0, 1e3, 1e-14, 1.0)] {
        let r = run(&format!("d\nV1 a 0 {v}\nR1 a b {rr}\nD1 b 0 dm\n.model dm D(IS={is} N={n})\n.op"));
        let want = exact::diode_series(v, rr, is, n * VT27);
        let got = op(&r, "i(d1)");
        // within 1e-9, plus the gmin leak across the junction (1e-12 S, as SPICE)
        assert!((got - want).abs() <= 1e-9 * want.abs() + 1e-12 * v.abs(), "V={v}: {got} vs {want}");
        assert!((op(&r, "i(r1)") - got).abs() <= 1e-9 * got.abs() + 1e-11, "the same current through R (but the gmin leak)");
    }
}

#[test]
fn diode_series_resistance_acts_as_an_external_resistor() {
    let r = run("d\nV1 a 0 5\nR1 a b 1k\nD1 b 0 dm\n.model dm D(IS=1e-14 RS=10)\n.op");
    // same as an external 10 Ω, without an internal node
    let want = exact::diode_series(5.0, 1010.0, 1e-14, VT27);
    assert!((op(&r, "i(d1)") / want - 1.0).abs() < 1e-9);
    assert_eq!(r.circuit.as_ref().unwrap().nodes.len(), 3);
    // and in reverse
    let r = run("d\nV1 a 0 -5\nR1 a b 1k\nD1 b 0 dm\n.model dm D(IS=1e-14 RS=10)\n.op");
    assert!((op(&r, "i(d1)") + 1e-14).abs() < 1e-11 * 5.0, "{}", op(&r, "i(d1)"));
}

#[test]
fn switch_closes_on_its_control_and_the_capacitor_charges_from_then() {
    // a voltage-controlled switch driven by a pulse at 1 ms, in series with an RC
    let net = "switch\nV1 in 0 5\nS1 in a ctl 0 sw\nVc ctl 0 PULSE(0 1 1m 0 0 1 2)\nR1 a out 1k\nC1 out 0 1u IC=0\n.model sw SW(VT=0.5 VH=0.1 RON=1m ROFF=1e12)\n.tran 10u 6m UIC";
    let r = run(net);
    let e = tran_err(&r, "v(out)", |t| if t <= 1e-3 { 0.0 } else { exact::rc_step(5.0, 1e3 + 1e-3, 1e-6, 0.0, t - 1e-3) });
    assert!(e < 5e-4, "{e}");
}

#[test]
fn half_wave_rectifier_with_smoothing() {
    // 10 V peak, 50 Hz, 1N4148-like diode, 100 µF ∥ 1 kΩ
    let r = run("rect\nV1 in 0 SIN(0 10 50)\nD1 in out d\nC1 out 0 100u\nR1 out 0 1k\n.model d D(IS=2.52n N=1.752 RS=0.568)\n.tran 20u 100m");
    let t = r.tran.as_ref().unwrap();
    let (ko, kd) = (sig(&r, "v(out)"), sig(&r, "i(d1)"));
    // steady part: the last two periods
    let tail: Vec<usize> = (0..t.t.len()).filter(|&k| t.t[k] >= 0.06).collect();
    let vmax = tail.iter().map(|&k| t.y[k][ko]).fold(f64::MIN, f64::max);
    let vmin = tail.iter().map(|&k| t.y[k][ko]).fold(f64::MAX, f64::min);
    assert!(vmax > 8.8 && vmax < 9.6, "peak {vmax} (10 V less one diode drop)");
    // ripple ≈ I/(f·C) = (vmax/1k)/(50·100µ)
    let ripple = vmax - vmin;
    let est = vmax / 1e3 / (50.0 * 100e-6);
    assert!((ripple / est - 1.0).abs() < 0.25, "ripple {ripple} vs {est}");
    // the diode never conducts backwards (beyond its leakage)
    assert!(t.y.iter().all(|y| y[kd] > -1e-6), "reverse current");
    assert!(t.y.iter().all(|y| y[ko] > -1e-6 && y[ko] < 10.0));
}

#[test]
fn ic_holds_a_node_for_the_operating_point() {
    // without UIC, .ic fixes v(a) = 3 V in the op; then the cap discharges through R
    let r = run("ic\nR1 a 0 1k\nC1 a 0 1u\n.ic v(a)=3\n.tran 10u 5m");
    let e = tran_err(&r, "v(a)", |t| 3.0 * (-t / 1e-3).exp());
    assert!(e < 2e-3, "{e}");
}

#[test]
fn sources_follow_their_waveforms() {
    let r = run("w\nV1 a 0 SIN(1 2 100 1m 0 30)\nR1 a 0 1\nV2 b 0 PWL(0 0 1m 2 3m -1)\nR2 b 0 1\n.tran 50u 4m");
    let ea = tran_err(&r, "v(a)", |t| if t <= 1e-3 { 1.0 + 2.0 * 0.5 } else { 1.0 + 2.0 * (2.0 * std::f64::consts::PI * 100.0 * (t - 1e-3) + std::f64::consts::PI / 6.0).sin() });
    assert!(ea < 1e-9, "{ea}");
    let eb = tran_err(&r, "v(b)", |t| if t <= 1e-3 { 2.0 * t / 1e-3 } else if t <= 3e-3 { 2.0 - 3.0 * (t - 1e-3) / 2e-3 } else { -1.0 });
    assert!(eb < 1e-9, "{eb}");
}

#[test]
fn problems_are_reported_not_hidden() {
    let o = run_text("t\nR1 a b 1k\nR2 b c 1k\n", &RunOptions::default());
    assert!(o.error.as_deref().unwrap_or("").contains("ground"), "{:?}", o.error);
    let o = run_text("t\nV1 a 0 1\nC1 a b 1u\nR1 b c 1k\n", &RunOptions::default());
    assert!(o.error.is_none());
    assert!(o.warnings.iter().any(|w| w.contains("no DC path") && w.contains("b")), "{:?}", o.warnings);
    let o = run_text("t\nV1 a 0 1\nL1 a 0 1m\n", &RunOptions::default());
    assert!(o.error.as_deref().unwrap_or("").contains("no unique solution"), "a source shorted by an inductor: {:?}", o.error);
    let o = run_text("t\nV1 a 0 1\nX1 a 0 sub\n", &RunOptions::default());
    assert!(o.error.as_deref().unwrap_or("").contains("line 3"), "{:?}", o.error);
}

#[test]
fn bridge_rectifier_with_a_floating_source() {
    // the source touches ground only through the diodes
    let r = run("bridge\nV1 a b SIN(0 12 50 0 0 0)\nD1 a out d\nD2 b out d\nD3 0 a d\nD4 0 b d\nC1 out 0 470u\nR1 out 0 220\n.model d D(IS=7.03n N=1.81 RS=34.1m)\n.tran 20u 100m");
    let t = r.tran.as_ref().unwrap();
    let k = sig(&r, "v(out)");
    let vmax = t.y.iter().map(|y| y[k]).fold(f64::MIN, f64::max);
    assert!(vmax > 10.0 && vmax < 11.6, "peak {vmax}: 12 V less two diode drops");
}
