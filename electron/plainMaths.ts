// The model writes maths as LaTeX even when told not to, and the window
// cannot typeset it. This rewrites it as plain text before it is shown:
// "$\frac{1}{2}\pi r^{2}$" becomes "(1/2)π r²". Code is left as written,
// and so are sums of money: "$5 against $7" is not a formula.
//
// It is only for showing. The conversation the model remembers and the
// saved files keep what it wrote.

const SYMBOLS: Record<string, string> = {
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", equiv: "≡", sim: "~", propto: "∝", ll: "≪", gg: "≫",
  infty: "∞", partial: "∂", nabla: "∇",
  to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒", implies: "⇒", iff: "⇔", Leftrightarrow: "⇔", mapsto: "↦",
  in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆", cup: "∪", cap: "∩", emptyset: "∅", forall: "∀", exists: "∃", setminus: "\\",
  mid: "|", lfloor: "⌊", rfloor: "⌋", lceil: "⌈", rceil: "⌉", langle: "⟨", rangle: "⟩",
  dots: "…", ldots: "…", cdots: "…", vdots: "⋮",
  circ: "∘", angle: "∠", degree: "°", prime: "′", perp: "⊥", parallel: "∥", triangle: "△",
  sum: "Σ", prod: "∏", int: "∫", oint: "∮", therefore: "∴", because: "∵",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
  vartheta: "θ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ",
  tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω"
}

// Written upright, as words: "\sin\theta" is "sin θ".
const NAMES = new Set(
  "sin cos tan sec csc cot arcsin arccos arctan sinh cosh tanh ln log exp max min sup inf lim det arg deg gcd mod Pr".split(" ")
)

// Commands whose argument is simply kept.
const WRAPPERS = new Set(
  "text textbf textit textrm mathrm mathbf mathit mathsf mathtt mathcal mathbb boldsymbol operatorname boxed mbox underline vec".split(" ")
)

const SPACERS = new Set(["quad", "qquad", "enspace", "thinspace"])

// Sizing and layout, which plain text has no use for.
const DROPPED = new Set(
  "left right big bigl bigr Big Bigl Bigr bigg biggl biggr Bigg displaystyle textstyle limits nolimits nonumber".split(" ")
)

const ACCENTS: Record<string, string> = { bar: "̄", overline: "̄", hat: "̂", tilde: "̃", dot: "̇" }

const RAISED: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "-": "⁻", "+": "⁺", n: "ⁿ"
}
const LOWERED: Record<string, string> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉"
}

// Stand-ins for braces that are meant to be seen ("\{1, 2\}"), for a "]"
// that is part of a formula, and for the start of each line of one.
const OPEN = "\u0001"
const CLOSE = "\u0002"
const BRACKET = "\u0003"
const LINE = "\u0004"

// What is between the "{" at `at` and its partner (or the one symbol there,
// as in "\frac12"), where reading goes on, and whether it was all there.
function group(source: string, at: number): [string, number, boolean] {
  while (source[at] === " ") at++
  if (source[at] === "{") {
    let depth = 0
    for (let i = at; i < source.length; i++) {
      if (source[i] === "\\") i++
      else if (source[i] === "{") depth++
      else if (source[i] === "}" && --depth === 0) return [source.slice(at + 1, i), i + 1, true]
    }
    return [source.slice(at + 1), source.length, false]
  }
  const word = /^\\(?:[a-zA-Z]+|.)/.exec(source.slice(at))
  if (word) return [word[0], at + word[0].length, true]
  return [source[at] ?? "", Math.min(at + 1, source.length), at < source.length]
}

// The argument of "^" or "_". Unbraced digits are taken together: the
// model writes "10^-3" and "x^10" and means all of it.
function scriptArgument(source: string, at: number): [string, number, boolean] {
  const digits = /^-?\d+/.exec(source.slice(at))
  if (digits) return [digits[0], at + digits[0].length, true]
  return group(source, at)
}

// One number or letter, perhaps with a small figure on it, or something
// already in brackets: it needs no brackets of its own.
const simple = (x: string) =>
  /^-?(?:\d+(?:\.\d+)?|[A-Za-zα-ωΑ-Ω∞])[⁰¹²³⁴⁵⁶⁷⁸⁹ⁿ₀-₉]*$/.test(x) || /^\([^()]*\)$/.test(x)

function raised(x: string): string {
  if (x === "∘") return "°"
  if (/^(?:-?\d+|n)$/.test(x)) return [...x].map((c) => RAISED[c]).join("")
  return simple(x) ? `^${x}` : `^(${x})`
}

function lowered(x: string): string {
  if (/^\d+$/.test(x)) return [...x].map((c) => LOWERED[c]).join("")
  return simple(x) || /^[A-Za-z0-9]+$/.test(x) ? `_${x}` : `_(${x})`
}

// The limits of a sum, an integral or a limit, in either order, shown as
// "Σ[n=1 to 12]": with "_" the window would read pairs of them as italics.
function limits(source: string, at: number): [string, number] {
  const found: { _?: string; "^"?: string } = {}
  let i = at
  for (;;) {
    const mark = source[i]
    if ((mark !== "_" && mark !== "^") || found[mark] !== undefined) break
    const [inner, next] = scriptArgument(source, i + 1)
    found[mark] = maths(inner).trim()
    i = next
  }
  const { _: low, "^": high } = found
  if (low === undefined) return [raised(high ?? ""), i]
  return [(high === undefined ? `[${low}` : `[${low} to ${high}`) + BRACKET, i]
}

function fraction(top: string, bottom: string, after: string): string {
  const upper = /[+\-−=/\s]/.test(top.slice(1)) ? `(${top})` : top
  const lower = simple(bottom) ? bottom : `(${bottom})`
  const whole = `${upper}/${lower}`
  // "(1/2)x", not "1/2x", which reads as one over 2x.
  const runsOn = /^\s*(?:[A-Za-z(\[{^]|\\(?!(?:right|quad|qquad|approx|le|ge|leq|geq|neq|times|cdot|pm|implies|to|Rightarrow|rightarrow|equiv|div|end|text)(?![a-zA-Z]))[a-zA-Z])/
  return runsOn.test(after) ? `(${whole})` : whole
}

function environment(name: string, body: string): string {
  const rows = body
    .split(/\\\\/)
    .map((row) => row.split(/(?<!\\)&/).map((cell) => maths(cell).trim()))
    .filter((cells) => cells.some(Boolean))
  if (/matrix|array/.test(name)) {
    const table = rows.map((cells) => cells.join(", ")).join("; ")
    return name === "vmatrix" ? `|${table}|` : `[${table}${BRACKET}`
  }
  if (name.startsWith("cases")) return `${OPEN} ${rows.map((cells) => cells.join(" ")).join("; ")} ${CLOSE}`
  return rows.map((cells) => LINE + cells.join(" ").trim()).join("\n")
}

// The command at `at`: what to show for it, where reading goes on, and
// whether it is one whose limits are written under and over it.
function command(source: string, at: number): [string, number, boolean] {
  const word = /^\\([a-zA-Z]+)\*?/.exec(source.slice(at))
  if (!word) {
    const mark = source[at + 1] ?? ""
    if (mark === "\\") return ["\n", at + 2, false]
    if (mark === "{") return [OPEN, at + 2, false]
    if (mark === "}") return [CLOSE, at + 2, false]
    if (mark === "!" || "()[]".includes(mark)) return ["", at + 2, false]
    if (",;: ".includes(mark)) return [" ", at + 2, false]
    return [mark, at + 2, false]
  }
  const name = word[1]
  let end = at + word[0].length
  const asWritten: [string, number, boolean] = [word[0], end, false]
  if (/^[dt]?(?:frac|binom)$/.test(name)) {
    const [a, middle, first] = group(source, end)
    const [b, after, second] = group(source, middle)
    if (!first || !second) return asWritten // still being written
    const [x, y] = [maths(a).trim(), maths(b).trim()]
    return [name.endsWith("frac") ? fraction(x, y, source.slice(after)) : `C(${x}, ${y})`, after, false]
  }
  if (name === "sqrt") {
    const index = /^\s*\[([^\]]*)\]/.exec(source.slice(end))
    if (index) end += index[0].length
    const [a, after, whole] = group(source, end)
    if (!whole) return asWritten
    const x = maths(a).trim()
    const sign = !index ? "√" : index[1] === "3" ? "∛" : index[1] === "4" ? "∜" : `${maths(index[1])}√`
    return [sign + (simple(x) ? x : `(${x})`), after, false]
  }
  if (name === "begin") {
    const [kind, after] = group(source, end)
    const close = `\\end{${kind}}`
    const stop = source.indexOf(close, after)
    if (stop < 0) return asWritten
    let body = source.slice(after, stop)
    if (kind === "array") body = body.replace(/^\s*\{[^}]*\}/, "")
    return [environment(kind, body), stop + close.length, false]
  }
  if (name === "end") return ["", group(source, end)[1], false]
  if (name === "pmod") {
    const [a, after] = group(source, end)
    return [`(mod ${maths(a)})`, after, false]
  }
  if (WRAPPERS.has(name) || name in ACCENTS) {
    const [a, after, whole] = group(source, end)
    if (!whole) return asWritten
    const x = maths(a)
    if (!(name in ACCENTS)) return [x, after, false]
    return [x.trim().length === 1 ? x.trim() + ACCENTS[name] : `${name}(${x.trim()})`, after, false]
  }
  if (DROPPED.has(name)) {
    if (source[end] === "]") return [BRACKET, end + 1, false]
    return ["", source[end] === "." ? end + 1 : end, false]
  }
  if (SPACERS.has(name)) return [" ", end, false]
  if (name in SYMBOLS) return [SYMBOLS[name], end, "Σ∏∫∮".includes(SYMBOLS[name])]
  if (NAMES.has(name)) {
    const space = /^[A-Za-z0-9α-ω\\{]/.test(source.slice(end)) ? " " : ""
    return [name + space, end, /^(?:lim|max|min|sup|inf)$/.test(name)]
  }
  return [name, end, false]
}

// The inside of a formula, as plain text.
function maths(source: string): string {
  let out = ""
  let afterOperator = false // after Σ, ∫ or the like, which take limits
  let i = 0
  while (i < source.length) {
    const c = source[i]
    if (c === "\\") {
      const [text, next, operator] = command(source, i)
      out += text
      afterOperator = operator
      i = next
    } else if ((c === "^" || c === "_") && afterOperator) {
      const [text, next] = limits(source, i)
      out += text
      afterOperator = false
      i = next
    } else if (c === "^" || c === "_") {
      const [inner, next] = scriptArgument(source, i + 1)
      const x = maths(inner).trim()
      out += c === "^" ? raised(x) : lowered(x)
      i = next
    } else if (c === "{") {
      const [inner, next] = group(source, i)
      out += maths(inner)
      i = next
    } else {
      if (c !== "}") out += c === "~" ? " " : c === "]" ? BRACKET : c
      if (c !== " " && c !== "}") afterOperator = false
      i++
    }
  }
  return out
}

// LaTeX written without dollar signs round it. Only what can be nothing
// else is rewritten: known commands, and "^{" and "_{".
const LOOSE = new RegExp(
  `\\\\(?:${[...Object.keys(SYMBOLS), ...NAMES, ...WRAPPERS, ...SPACERS, ...DROPPED, "d?frac", "tfrac", "d?binom", "sqrt", "begin"].join("|")})(?![a-zA-Z])|[\\^_]\\{`,
  "g"
)

function loose(text: string): string {
  let out = ""
  let done = 0
  LOOSE.lastIndex = 0
  for (let found = LOOSE.exec(text); found; found = LOOSE.exec(text)) {
    const at = found.index
    let shown: string
    let next: number
    if (text[at] === "\\") {
      ;[shown, next] = command(text, at)
    } else {
      const [inner, after, whole] = group(text, at + 1)
      shown = !whole ? text.slice(at, after) : text[at] === "^" ? raised(maths(inner).trim()) : lowered(maths(inner).trim())
      next = after
    }
    out += text.slice(done, at) + shown
    done = next
    LOOSE.lastIndex = next
  }
  return out + text.slice(done)
}

// "$$...$$", "\[...\]" and "\(...\)".
const MARKED = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g
// "$...$", by the usual rule: nothing but a formula starts straight after a
// dollar sign, ends straight before one and is not followed by a figure.
const DOLLARS = /\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/g

function looksLikeMaths(inner: string): boolean {
  if (/[\\^_={}<>]/.test(inner) || /^\S{1,24}$/.test(inner)) return true
  // A sum, a point or a range, such as "100 - (70 / 2)" or "(6, 0)": no word
  // longer than a variable's or a function's name, so not a sentence.
  if (!/[-+−*/×÷()[\]|,]/.test(inner)) return false
  return (inner.match(/[A-Za-z]+/g) ?? []).every((word) => word.length <= 2 || NAMES.has(word))
}

// Limits the model typed itself, "∫_(-π/3)^(π/3)" or "]_0^1".
const BOUND = String.raw`(\((?:[^()\n]|\([^()\n]*\))*\)|\{[^{}\n]*\}|-?[A-Za-z0-9α-ωΑ-Ω∞]+(?:\.\d+)?)`
const TYPED_LIMITS = new RegExp(String.raw`([∫∮Σ∏\]\u0003])_${BOUND}(?:\^${BOUND})?`, "g")

function typedLimits(text: string): string {
  const bare = (x: string) => (/^[({]/.test(x) ? x.slice(1, -1) : x)
  return text.replace(TYPED_LIMITS, (whole, sign: string, low: string, high?: string) => {
    if (sign === "]" || sign === BRACKET) return high === undefined ? whole : `${sign} from ${bare(low)} to ${bare(high)}`
    return `${sign}[${bare(low)}${high === undefined ? "" : ` to ${bare(high)}`}${BRACKET}`
  })
}

// "2*pi*r" is a multiplication, which the window would read as italics. An
// asterisk after a letter and before a bracket, as in "V*(s)", is left.
const TIMES = /(?<=[\p{L}\p{N})\]\u0003])\*(?=[\p{L}\p{N}√])|(?<=[\p{N})\]\u0003])\*(?=[([−-])/gu
const SPACED_TIMES = /(?<=[\p{N})\]\u0003]) \* (?=[\p{N}([√−-])/gu

// The inside of a formula that was marked as one.
const formula = (inner: string) => LINE + maths(inner).trim().replaceAll("\n", "\n" + LINE)

function prose(text: string): string {
  const unmarked = text
    .replace(MARKED, (_whole, a?: string, b?: string, c?: string) => formula(a ?? b ?? c ?? ""))
    .replace(DOLLARS, (whole, inner: string) => (looksLikeMaths(inner) ? formula(inner) : whole))
  return typedLimits(loose(unmarked))
    .replace(TIMES, "×")
    .replace(SPACED_TIMES, " × ")
    .replaceAll(OPEN, "{")
    .replaceAll(CLOSE, "}")
}

// A line of a formula must not be read as a list, a quotation, a heading or
// a rule once its dollar signs have gone: "- 3" would lose its minus sign
// to a bullet, and "> 0" its sign to a quotation.
function lineOfFormula(indent: string, line: string): string {
  if (/^-(?=\s|$)/.test(line)) return indent + "−" + line.slice(1)
  if (indent.length > 3) return indent + line // a backslash would show in code
  if (/^(?:[+*](?=\s|$)|>|#{1,6}(?=\s|$)|[-=]{2,}\s*$|=\s*$)/.test(line)) return indent + "\\" + line
  return indent + line.replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2")
}

// Takes the stand-ins out again. A "]" of a formula must not run into a "("
// or "[": the window would read "∫[0 to 1](1-x²)" as a link and show the
// limits alone.
function settle(text: string): string {
  return text
    .replace(/\u0003(?=\u0004*[([])/g, "] ")
    .replace(/\](?=\u0004+[([])/g, "] ")
    .replaceAll(BRACKET, "]")
    .replace(/^((?:[ \t]*\u0004)+[ \t]*)(.*)$/gm, (_whole, indent: string, line: string) =>
      lineOfFormula(indent.replaceAll(LINE, ""), line.replaceAll(LINE, ""))
    )
    .replaceAll(LINE, "")
}

export function plainMaths(text: string): string {
  // Code is shown as written: only what lies between it is rewritten.
  return settle(
    text
      .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
      .map((piece, index) => (index % 2 === 1 ? piece : prose(piece)))
      .join("")
  )
}
