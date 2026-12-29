//! SPICE netlist parser (a subset), kept apart from the circuit solver so that model import can use it
//! on its own: the page's schematic editor writes a netlist, and an imported `.cir` file goes through the
//! same path. It only reads text into plain data (`Netlist`); `circuit::Circuit::from_netlist` turns that
//! into equations.
//!
//! Supported, with SPICE's conventions:
//! - the first line is the title (always, as in SPICE); `*` starts a comment line, `;` or ` $ ` an inline
//!   comment; a line starting with `+` continues the previous one; names and keywords are case-insensitive;
//!   node `0` (alias `gnd`) is ground.
//! - values with scale suffixes `f p n u m k meg g t mil` (`1F` is a femto, as in SPICE: write `1` for a
//!   farad); letters after the suffix are ignored (`10uF`, `4.7kohm`, `5V`).
//! - elements: `R`, `C [IC=v]`, `L [IC=i]`, independent sources `V` and `I` with `DC`, `AC mag [phase]`,
//!   `PULSE(v1 v2 td tr tf pw per)`, `SIN(vo va freq td theta phase)`, `PWL(t1 v1 t2 v2 ...)`; diodes
//!   `D a k model`; voltage-controlled switches `S n+ n- nc+ nc- model [ON|OFF]`.
//! - `.model name D(IS= N= RS=)`, `.model name SW(VT= VH= RON= ROFF=)`, `.op`, `.tran tstep tstop
//!   [tstart [tmax]] [UIC]`, `.ac dec|oct|lin n fstart fstop`, `.ic v(node)=value`, `.end`.
//!
//! Anything else is reported: unsupported element letters are errors (the result would be wrong without
//! them), unknown dot commands and model parameters are warnings.

/// One parsed netlist.
#[derive(Clone, Debug, Default)]
pub struct Netlist {
    pub title: String,
    pub elements: Vec<Element>,
    pub models: Vec<Model>,
    pub analyses: Vec<Analysis>,
    /// `.ic v(node)=value`
    pub ics: Vec<(String, f64)>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    R,
    C,
    L,
    V,
    I,
    D,
    S,
}

impl Kind {
    pub fn letter(self) -> char {
        match self {
            Kind::R => 'r',
            Kind::C => 'c',
            Kind::L => 'l',
            Kind::V => 'v',
            Kind::I => 'i',
            Kind::D => 'd',
            Kind::S => 's',
        }
    }
}

/// A source waveform (time domain).
#[derive(Clone, Debug, PartialEq)]
pub enum Wave {
    Dc(f64),
    Pulse { v1: f64, v2: f64, td: f64, tr: f64, tf: f64, pw: f64, per: f64 },
    Sin { vo: f64, va: f64, freq: f64, td: f64, theta: f64, phase: f64 },
    Pwl(Vec<(f64, f64)>),
}

impl Wave {
    /// Value at time t. A zero rise or fall time is an ideal step: the value at the corner is the one
    /// before it, and anything later is the one after.
    pub fn at(&self, t: f64) -> f64 {
        match self {
            Wave::Dc(v) => *v,
            Wave::Pulse { v1, v2, td, tr, tf, pw, per } => {
                if t <= *td {
                    return *v1;
                }
                let mut s = t - td;
                if *per > 0.0 && per.is_finite() {
                    s -= (s / per).floor() * per;
                    if s == 0.0 && t > *td {
                        // exactly at a period boundary: the end of the previous period (back at v1)
                        return *v1;
                    }
                }
                if s < *tr {
                    v1 + (v2 - v1) * s / tr
                } else if s <= tr + pw {
                    *v2
                } else if s < tr + pw + tf {
                    v2 + (v1 - v2) * (s - tr - pw) / tf
                } else {
                    *v1
                }
            }
            Wave::Sin { vo, va, freq, td, theta, phase } => {
                let ph = phase.to_radians();
                if t <= *td {
                    vo + va * ph.sin()
                } else {
                    let s = t - td;
                    vo + va * (-theta * s).exp() * (2.0 * std::f64::consts::PI * freq * s + ph).sin()
                }
            }
            Wave::Pwl(p) => {
                if p.is_empty() {
                    return 0.0;
                }
                if t <= p[0].0 {
                    return p[0].1;
                }
                for w in p.windows(2) {
                    let ((t0, v0), (t1, v1)) = (w[0], w[1]);
                    if t <= t1 {
                        return if t1 > t0 { v0 + (v1 - v0) * (t - t0) / (t1 - t0) } else { v1 };
                    }
                }
                p[p.len() - 1].1
            }
        }
    }

    /// The value at t = 0 seen by the operating point (DC).
    pub fn dc(&self) -> f64 {
        self.at(0.0)
    }

    /// Corners of the waveform in (0, tstop]: the time stepper lands on each and restarts from it.
    pub fn breakpoints(&self, tstop: f64) -> Vec<f64> {
        let mut b = Vec::new();
        match self {
            Wave::Dc(_) => {}
            Wave::Pulse { td, tr, tf, pw, per, .. } => {
                let corners = [0.0, *tr, tr + pw, tr + pw + tf];
                let mut start = *td;
                for _ in 0..1_000_000 {
                    if start > tstop {
                        break;
                    }
                    for c in corners {
                        let t = start + c;
                        if t > 0.0 && t <= tstop {
                            b.push(t);
                        }
                    }
                    if !(*per > 0.0 && per.is_finite()) {
                        break;
                    }
                    start += per;
                }
            }
            Wave::Sin { td, .. } => {
                if *td > 0.0 && *td <= tstop {
                    b.push(*td);
                }
            }
            Wave::Pwl(p) => b.extend(p.iter().map(|q| q.0).filter(|&t| t > 0.0 && t <= tstop)),
        }
        b
    }
}

#[derive(Clone, Debug)]
pub struct Element {
    /// full name, lower case, including the type letter (`r1`, `vin`)
    pub name: String,
    pub kind: Kind,
    /// node names, lower case; ground is `0`
    pub nodes: Vec<String>,
    /// R in ohm, C in farad, L in henry; 0 for sources, diodes and switches
    pub value: f64,
    /// capacitor voltage or inductor current at t = 0 (used with UIC)
    pub ic: Option<f64>,
    /// time-domain waveform of a source
    pub wave: Option<Wave>,
    /// small-signal (AC) magnitude and phase (degrees) of a source
    pub ac: Option<(f64, f64)>,
    /// model name of a diode or a switch
    pub model: Option<String>,
    /// switch: starts on (`ON`) or off (`OFF`); diode: area factor
    pub on: Option<bool>,
    pub area: f64,
    /// 1-based line in the input
    pub line: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModelKind {
    D,
    Sw,
}

#[derive(Clone, Debug)]
pub struct Model {
    pub name: String,
    pub kind: ModelKind,
    pub params: Vec<(String, f64)>,
}

impl Model {
    pub fn get(&self, key: &str) -> Option<f64> {
        self.params.iter().find(|p| p.0 == key).map(|p| p.1)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sweep {
    Dec,
    Oct,
    Lin,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Analysis {
    Op,
    Tran { tstep: f64, tstop: f64, tstart: f64, tmax: f64, uic: bool },
    Ac { sweep: Sweep, n: usize, fstart: f64, fstop: f64 },
}

#[derive(Clone, Debug, PartialEq)]
pub struct ParseError {
    pub line: usize,
    pub msg: String,
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "line {}: {}", self.line, self.msg)
    }
}

/// A SPICE number: `4.7k`, `1meg`, `10uF`, `2.5e-3`, `1mil`. None if it does not start with a number.
pub fn parse_value(s: &str) -> Option<f64> {
    let s = s.trim().to_ascii_lowercase();
    let b = s.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let ds = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
    }
    if i == ds || (i == ds + 1 && b[ds] == b'.') {
        return None;
    }
    // exponent, only if digits follow
    if i < b.len() && b[i] == b'e' {
        let mut j = i + 1;
        if j < b.len() && (b[j] == b'+' || b[j] == b'-') {
            j += 1;
        }
        let es = j;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if j > es {
            i = j;
        }
    }
    let rest = &s[i..];
    if rest.starts_with("mil") {
        return s[..i].parse::<f64>().ok().map(|v| v * 25.4e-6);
    }
    let pow: i32 = if rest.starts_with("meg") {
        6
    } else {
        match rest.as_bytes().first() {
            Some(b'f') => -15,
            Some(b'p') => -12,
            Some(b'n') => -9,
            Some(b'u') => -6,
            Some(b'm') => -3,
            Some(b'k') => 3,
            Some(b'g') => 9,
            Some(b't') => 12,
            _ => 0,
        }
    };
    // scale through the decimal exponent so that 10u is exactly the double nearest 1e-5
    let num = &s[..i];
    match num.find('e') {
        None => format!("{num}e{pow}").parse().ok(),
        Some(p) => {
            let e: i32 = num[p + 1..].parse().ok()?;
            format!("{}e{}", &num[..p], e + pow).parse().ok()
        }
    }
}

/// Split one logical line into tokens: whitespace, commas and parentheses separate; `=` is a token.
fn tokens(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in line.chars() {
        match ch {
            ' ' | '\t' | ',' | '(' | ')' => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            '=' => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
                out.push("=".into());
            }
            c => cur.push(c.to_ascii_lowercase()),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn strip_comment(l: &str) -> &str {
    let mut end = l.len();
    if let Some(p) = l.find(';') {
        end = end.min(p);
    }
    if let Some(p) = l.find(" $") {
        end = end.min(p);
    }
    if let Some(p) = l.find("\t$") {
        end = end.min(p);
    }
    &l[..end]
}

fn node_name(s: &str) -> String {
    if s == "gnd" {
        "0".into()
    } else {
        s.to_string()
    }
}

struct Cursor<'a> {
    t: &'a [String],
    i: usize,
    line: usize,
}

impl<'a> Cursor<'a> {
    fn err<T>(&self, msg: impl Into<String>) -> Result<T, ParseError> {
        Err(ParseError { line: self.line, msg: msg.into() })
    }
    fn peek(&self) -> Option<&str> {
        self.t.get(self.i).map(|s| s.as_str())
    }
    fn next(&mut self) -> Option<&'a str> {
        let r = self.t.get(self.i).map(|s| s.as_str());
        self.i += 1;
        r
    }
    fn num(&mut self, what: &str) -> Result<f64, ParseError> {
        match self.next() {
            Some(s) => match parse_value(s) {
                Some(v) => Ok(v),
                None => self.err(format!("{what}: \"{s}\" is not a number")),
            },
            None => self.err(format!("{what} is missing")),
        }
    }
    /// numbers until the next non-number
    fn nums(&mut self) -> Vec<f64> {
        let mut v = Vec::new();
        while let Some(s) = self.peek() {
            match parse_value(s) {
                Some(x) => {
                    v.push(x);
                    self.i += 1;
                }
                None => break,
            }
        }
        v
    }
    fn nodes(&mut self, n: usize, name: &str) -> Result<Vec<String>, ParseError> {
        let mut v = Vec::new();
        for k in 0..n {
            match self.next() {
                Some(s) => v.push(node_name(s)),
                None => return self.err(format!("{name}: node {} of {n} is missing", k + 1)),
            }
        }
        Ok(v)
    }
}

/// Parse a whole netlist.
pub fn parse(text: &str) -> Result<Netlist, ParseError> {
    // logical lines: (1-based first physical line, text) with continuations joined
    let mut lines: Vec<(usize, String)> = Vec::new();
    let mut title: Option<String> = None;
    for (k, raw) in text.lines().enumerate() {
        let raw = raw.trim_end_matches('\r');
        if title.is_none() {
            title = Some(raw.trim().to_string());
            continue;
        }
        let l = raw.trim_start();
        if l.starts_with('*') || l.trim().is_empty() {
            continue;
        }
        let l = strip_comment(l);
        if let Some(rest) = l.strip_prefix('+') {
            match lines.last_mut() {
                Some(last) => {
                    last.1.push(' ');
                    last.1.push_str(rest);
                }
                None => return Err(ParseError { line: k + 1, msg: "a continuation line (+) with nothing before it".into() }),
            }
        } else {
            lines.push((k + 1, l.to_string()));
        }
    }
    let mut nl = Netlist { title: title.unwrap_or_default(), ..Default::default() };
    let mut seen = std::collections::HashSet::new();
    for (line, l) in &lines {
        let t = tokens(l);
        if t.is_empty() {
            continue;
        }
        let mut c = Cursor { t: &t, i: 0, line: *line };
        let first = c.next().unwrap();
        if let Some(cmd) = first.strip_prefix('.') {
            match cmd {
                "end" => break,
                "title" => nl.title = l.trim()[6..].trim().to_string(),
                "op" => nl.analyses.push(Analysis::Op),
                "tran" => {
                    let tstep = c.num("tstep")?;
                    let tstop = c.num("tstop")?;
                    let more = c.nums();
                    let uic = matches!(c.peek(), Some("uic"));
                    if !(tstep > 0.0 && tstop > 0.0) {
                        return c.err(".tran: the step and the stop time must be positive");
                    }
                    nl.analyses.push(Analysis::Tran { tstep, tstop, tstart: more.first().copied().unwrap_or(0.0), tmax: more.get(1).copied().unwrap_or(f64::INFINITY), uic });
                }
                "ac" => {
                    let sweep = match c.next() {
                        Some("dec") => Sweep::Dec,
                        Some("oct") => Sweep::Oct,
                        Some("lin") => Sweep::Lin,
                        _ => return c.err(".ac: the sweep must be dec, oct or lin"),
                    };
                    let n = c.num("number of points")?.round() as usize;
                    let fstart = c.num("start frequency")?;
                    let fstop = c.num("stop frequency")?;
                    if n == 0 || !(fstart > 0.0) || fstop < fstart {
                        return c.err(".ac: need points ≥ 1 and 0 < fstart ≤ fstop");
                    }
                    nl.analyses.push(Analysis::Ac { sweep, n, fstart, fstop });
                }
                "ic" => {
                    // v ( node ) = value  →  tokens: v node = value
                    while let Some(tk) = c.next() {
                        if tk != "v" {
                            return c.err(format!(".ic: expected v(node)=value, found \"{tk}\""));
                        }
                        let node = match c.next() {
                            Some(n) => node_name(n),
                            None => return c.err(".ic: node missing"),
                        };
                        if c.next() != Some("=") {
                            return c.err(".ic: expected = after v(node)");
                        }
                        let v = c.num(".ic value")?;
                        nl.ics.push((node, v));
                    }
                }
                "model" => {
                    let name = match c.next() {
                        Some(n) => n.to_string(),
                        None => return c.err(".model: name missing"),
                    };
                    let kind = match c.next() {
                        Some("d") => ModelKind::D,
                        Some("sw") => ModelKind::Sw,
                        Some(k) => return c.err(format!(".model {name}: type \"{k}\" is not supported (D and SW are)")),
                        None => return c.err(".model: type missing"),
                    };
                    let known: &[&str] = if kind == ModelKind::D { &["is", "n", "rs"] } else { &["vt", "vh", "ron", "roff"] };
                    let mut params = Vec::new();
                    while let Some(key) = c.next() {
                        if c.next() != Some("=") {
                            return c.err(format!(".model {name}: expected key=value after \"{key}\""));
                        }
                        let v = c.num(key)?;
                        if known.contains(&key) {
                            params.push((key.to_string(), v));
                        } else {
                            nl.warnings.push(format!("line {line}: .model {name}: parameter {key} is not modelled, ignored"));
                        }
                    }
                    nl.models.push(Model { name, kind, params });
                }
                "options" | "option" | "probe" | "print" | "plot" | "save" | "control" | "endc" => {
                    nl.warnings.push(format!("line {line}: .{cmd} ignored"));
                }
                _ => nl.warnings.push(format!("line {line}: .{cmd} is not supported, ignored")),
            }
            continue;
        }
        let name = first.to_string();
        if !seen.insert(name.clone()) {
            return c.err(format!("{name} is defined twice"));
        }
        let kind = match name.as_bytes()[0] {
            b'r' => Kind::R,
            b'c' => Kind::C,
            b'l' => Kind::L,
            b'v' => Kind::V,
            b'i' => Kind::I,
            b'd' => Kind::D,
            b's' => Kind::S,
            other => {
                let what = match other {
                    b'e' | b'f' | b'g' | b'h' => "controlled sources",
                    b'q' => "bipolar transistors",
                    b'm' => "MOSFETs",
                    b'j' => "JFETs",
                    b'x' => "subcircuits",
                    b'k' => "mutual inductance",
                    b't' => "transmission lines",
                    _ => "this element type",
                };
                return c.err(format!("{name}: {what} are not supported yet"));
            }
        };
        let mut e = Element { name: name.clone(), kind, nodes: vec![], value: 0.0, ic: None, wave: None, ac: None, model: None, on: None, area: 1.0, line: *line };
        match kind {
            Kind::R | Kind::C | Kind::L => {
                e.nodes = c.nodes(2, &name)?;
                // SPICE also allows r=value
                if c.peek().map(|s| s.len() == 1 && s.as_bytes()[0] == kind.letter() as u8).unwrap_or(false) && c.t.get(c.i + 1).map(|s| s == "=").unwrap_or(false) {
                    c.i += 2;
                }
                e.value = c.num(&format!("{name}: value"))?;
                while let Some(k) = c.next() {
                    match k {
                        "ic" if kind != Kind::R => {
                            if c.next() != Some("=") {
                                return c.err(format!("{name}: expected IC=value"));
                            }
                            e.ic = Some(c.num("IC")?);
                        }
                        other => nl.warnings.push(format!("line {line}: {name}: \"{other}\" ignored")),
                    }
                }
                if kind == Kind::R && e.value == 0.0 {
                    return c.err(format!("{name}: a resistance of 0 Ω (use a wire, or a small value)"));
                }
                if !(e.value.is_finite()) || (kind != Kind::R && e.value <= 0.0) || e.value < 0.0 {
                    return c.err(format!("{name}: the value must be positive"));
                }
            }
            Kind::V | Kind::I => {
                e.nodes = c.nodes(2, &name)?;
                while let Some(k) = c.next() {
                    match k {
                        "dc" => e.wave = Some(Wave::Dc(c.num(&format!("{name}: DC value"))?)),
                        "ac" => {
                            let v = c.nums();
                            e.ac = Some((v.first().copied().unwrap_or(1.0), v.get(1).copied().unwrap_or(0.0)));
                        }
                        "pulse" => {
                            let v = c.nums();
                            if v.len() < 2 {
                                return c.err(format!("{name}: PULSE needs at least v1 and v2"));
                            }
                            let g = |k: usize, d: f64| v.get(k).copied().unwrap_or(d);
                            e.wave = Some(Wave::Pulse { v1: v[0], v2: v[1], td: g(2, 0.0), tr: g(3, 0.0).max(0.0), tf: g(4, 0.0).max(0.0), pw: g(5, f64::INFINITY), per: g(6, f64::INFINITY) });
                        }
                        "sin" => {
                            let v = c.nums();
                            if v.len() < 3 {
                                return c.err(format!("{name}: SIN needs vo, va and freq"));
                            }
                            let g = |k: usize| v.get(k).copied().unwrap_or(0.0);
                            e.wave = Some(Wave::Sin { vo: v[0], va: v[1], freq: v[2], td: g(3), theta: g(4), phase: g(5) });
                        }
                        "pwl" => {
                            let v = c.nums();
                            if v.len() < 2 || v.len() % 2 != 0 {
                                return c.err(format!("{name}: PWL needs time-value pairs"));
                            }
                            let p: Vec<(f64, f64)> = v.chunks(2).map(|q| (q[0], q[1])).collect();
                            if p.windows(2).any(|w| w[1].0 < w[0].0) {
                                return c.err(format!("{name}: PWL times must not decrease"));
                            }
                            e.wave = Some(Wave::Pwl(p));
                        }
                        s => match parse_value(s) {
                            Some(v) if e.wave.is_none() => e.wave = Some(Wave::Dc(v)),
                            _ => return c.err(format!("{name}: \"{s}\" not understood (DC, AC, PULSE, SIN or PWL)")),
                        },
                    }
                }
                if e.wave.is_none() {
                    e.wave = Some(Wave::Dc(0.0));
                }
            }
            Kind::D => {
                e.nodes = c.nodes(2, &name)?;
                e.model = Some(match c.next() {
                    Some(m) => m.to_string(),
                    None => return c.err(format!("{name}: model name missing")),
                });
                if let Some(a) = c.peek().and_then(parse_value) {
                    e.area = a;
                }
            }
            Kind::S => {
                e.nodes = c.nodes(4, &name)?;
                e.model = Some(match c.next() {
                    Some(m) => m.to_string(),
                    None => return c.err(format!("{name}: model name missing")),
                });
                match c.next() {
                    Some("on") => e.on = Some(true),
                    Some("off") => e.on = Some(false),
                    Some(o) => nl.warnings.push(format!("line {line}: {name}: \"{o}\" ignored")),
                    None => {}
                }
            }
        }
        nl.elements.push(e);
    }
    // models referenced must exist and be of the right type
    for e in &nl.elements {
        if let Some(m) = &e.model {
            let want = if e.kind == Kind::D { ModelKind::D } else { ModelKind::Sw };
            match nl.models.iter().find(|x| &x.name == m) {
                Some(x) if x.kind == want => {}
                Some(_) => return Err(ParseError { line: e.line, msg: format!("{}: model {m} is of the wrong type", e.name) }),
                None => return Err(ParseError { line: e.line, msg: format!("{}: model {m} is not defined (.model {m} {})", e.name, if want == ModelKind::D { "D(IS=…)" } else { "SW(VT=…)" }) }),
            }
        }
    }
    Ok(nl)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values() {
        for (s, v) in [("4.7k", 4.7e3), ("1meg", 1e6), ("1MEG", 1e6), ("10uF", 1e-5), ("2.5e-3", 2.5e-3), ("1m", 1e-3), ("5V", 5.0), ("1f", 1e-15), ("3", 3.0), ("-2.2n", -2.2e-9), (".5", 0.5), ("1e3k", 1e6), ("2mil", 50.8e-6), ("1e", 1.0)] {
            let got = parse_value(s).unwrap();
            assert!((got / v - 1.0).abs() < 1e-12, "{s}: {got} vs {v}");
        }
        assert!(parse_value("abc").is_none());
        assert!(parse_value(".").is_none());
    }

    #[test]
    fn parse_rc() {
        let n = parse("RC test\nV1 in 0 DC 5\nR1 in out 1k ; load\n+ \nC1 out 0 1u IC=0\n.tran 10u 5m UIC\n.end\nR9 x y 1").unwrap();
        assert_eq!(n.title, "RC test");
        assert_eq!(n.elements.len(), 3, "stops at .end");
        assert_eq!(n.elements[2].ic, Some(0.0));
        assert_eq!(n.analyses[0], Analysis::Tran { tstep: 1e-5, tstop: 5e-3, tstart: 0.0, tmax: f64::INFINITY, uic: true });
    }

    #[test]
    fn sources_and_models() {
        let n = parse("t\nV1 a 0 PULSE(0 5 1m 0 0 2m 4m) AC 1 90\nI1 0 b sin(0 1m 50)\nV2 c gnd PWL(0 0, 1m 1, 2m 0)\nD1 a b dmod\n.model dmod D(IS=1e-14 N=1.5 BV=50)\nS1 b 0 c 0 sw1 OFF\n.model sw1 sw vt=0.5 vh=0.1 ron=1 roff=1meg\n.ic v(b)=2\n.ac dec 10 1 1meg\n.op").unwrap();
        assert_eq!(n.elements[0].ac, Some((1.0, 90.0)));
        assert!(matches!(n.elements[0].wave, Some(Wave::Pulse { v2, per, .. }) if v2 == 5.0 && per == 4e-3));
        assert_eq!(n.elements[2].nodes, vec!["c".to_string(), "0".to_string()]);
        assert_eq!(n.models[0].get("n"), Some(1.5));
        assert!(n.warnings.iter().any(|w| w.contains("bv")));
        assert_eq!(n.elements[4].on, Some(false));
        assert_eq!(n.ics, vec![("b".to_string(), 2.0)]);
        assert_eq!(n.analyses.len(), 2);
    }

    #[test]
    fn errors_point_at_the_line() {
        let e = parse("t\nR1 a 0 1k\nQ1 c b e npn").unwrap_err();
        assert_eq!(e.line, 3);
        assert!(e.msg.contains("bipolar"));
        let e = parse("t\nD1 a 0 nomodel").unwrap_err();
        assert!(e.msg.contains("not defined"), "{}", e.msg);
        let e = parse("t\nR1 a 0 1k\nR1 a 0 2k").unwrap_err();
        assert!(e.msg.contains("twice"));
        assert!(parse("t\nR1 a 0 abc").is_err());
    }

    #[test]
    fn waves() {
        let p = Wave::Pulse { v1: 0.0, v2: 5.0, td: 1.0, tr: 0.0, tf: 0.0, pw: 2.0, per: 4.0 };
        assert_eq!(p.at(1.0), 0.0, "ideal step: the corner keeps the value before it");
        assert_eq!(p.at(1.000001), 5.0);
        assert_eq!(p.at(3.0), 5.0);
        assert_eq!(p.at(3.5), 0.0);
        assert_eq!(p.at(5.5), 5.0, "second period");
        let b = p.breakpoints(6.0);
        assert!(b.contains(&1.0) && b.contains(&3.0) && b.contains(&5.0));
        let r = Wave::Pulse { v1: 0.0, v2: 1.0, td: 0.0, tr: 2.0, tf: 2.0, pw: 1.0, per: f64::INFINITY };
        assert_eq!(r.at(1.0), 0.5);
        assert_eq!(r.at(4.0), 0.5);
        let w = Wave::Pwl(vec![(0.0, 0.0), (1.0, 2.0), (2.0, 0.0)]);
        assert_eq!(w.at(0.5), 1.0);
        assert_eq!(w.at(5.0), 0.0);
        let s = Wave::Sin { vo: 1.0, va: 2.0, freq: 0.25, td: 0.0, theta: 0.0, phase: 0.0 };
        assert!((s.at(1.0) - 3.0).abs() < 1e-12);
    }
}
