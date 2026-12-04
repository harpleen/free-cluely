// Tests for electron/plainMaths.ts. Run with: npm test
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { plainMaths } = require(path.join(root, "dist-electron/plainMaths.js"))

const shows = (written, shown) => assert.equal(plainMaths(written), shown)
const asWritten = (text) => shows(text, text)

test("formulas the model writes between dollar signs", () => {
  shows("$E[\\max(X, Y)]$", "E[max(X, Y)]")
  shows("$E_2 = 1 + \\frac{1}{2}E_1 + \\frac{1}{2}E_3$", "E₂ = 1 + (1/2)E₁ + (1/2)E₃")
  shows("$V = \\frac{1}{12} \\sum_{n=1}^{12} \\max(V - 1, n)$", "V = (1/12) Σ[n=1 to 12] max(V - 1, n)")
  shows("$x \\in \\{1, \\dots, 10\\}$", "x ∈ {1, …, 10}")
  shows("$k = \\ln(1-p)/\\ln(1/p)$", "k = ln(1-p)/ln(1/p)")
  shows("$\\sqrt{2}$ and $\\sqrt{x^2+1}$", "√2 and √(x²+1)")
  shows("$\\frac{\\pi}{2}(e^4 - 1)$", "(π/2)(e⁴ - 1)")
  shows("$\\frac{x+1}{2\\pi}$", "(x+1)/(2π)")
  shows("$\\binom{5}{2} = 10$", "C(5, 2) = 10")
  shows("$25^\\circ$", "25°")
  shows("$\\sin\\theta \\le 1$", "sin θ ≤ 1")
  shows("$10^{-3}$ and $10^-3$", "10⁻³ and 10⁻³")
  shows("$\\int_0^{\\pi/2} \\cos x \\, dx$", "∫[0 to π/2] cos x   dx")
  shows("$\\lim_{x \\to 0} \\sum^{n} x$", "lim[x → 0] Σⁿ x")
  shows("**Answer: $\\frac{1}{3}$**", "**Answer: 1/3**")
  shows("$x$ is $3/6 = 1/2$.", "x is 3/6 = 1/2.")
})

test("formulas set apart, and tables of numbers", () => {
  shows("$$\n\\text{Profit} = 12 \\times 4\n$$", "Profit = 12 × 4")
  shows("\\[ a \\cdot b \\]", "a · b")
  shows("\\(n!\\)", "n!")
  shows("$M = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$", "M = [1, 2; 3, 4]")
})

test("LaTeX written without dollar signs", () => {
  shows("so 3 \\times 4 = 12", "so 3 × 4 = 12")
  shows("area = \\frac{1}{2} b h", "area = (1/2) b h")
  shows("x^{2} + y_{1}", "x² + y₁")
})

test("money is not a formula", () => {
  asWritten("The cargo costs $40 million and sells for $55 million.")
  asWritten("A spread of $2/MMBtu against $3/MMBtu.")
  asWritten("Buy at $5, sell at $7: $2 a unit.")
  asWritten("**Answer: $40**")
  asWritten("It is between $40-$55.")
  asWritten("Quoted in US$ and in £ ($1.27).")
})

// Each of these reached the screen from the model, 2 Dec 2026.
test("sums, points and ranges between dollar signs", () => {
  shows("At $(6, 0)$ with $(1, 2, 2)$", "At (6, 0) with (1, 2, 2)")
  shows("The line is $100 - (70 / 2)$.", "The line is 100 - (70 / 2).")
  shows("$3(20 - 2) - 1(10 - 1)$ over $[-3, 2]$", "3(20 - 2) - 1(10 - 1) over [-3, 2]")
  shows("which is $12 - 2x$", "which is 12 - 2x")
  shows("$P(A, B, C)$ and $i, j, k$", "P(A, B, C) and i, j, k")
})

test("limits the model typed, which would turn into italics", () => {
  shows("A = (1/2) ∫_(-π/3)^(π/3) (2 cos(2θ) - 3) dθ", "A = (1/2) ∫[-π/3 to π/3] (2 cos(2θ) - 3) dθ")
  shows("A₁ = ∫_0^(π/3) sin²(θ) dθ = [θ]_(2π/3)^π", "A₁ = ∫[0 to π/3] sin²(θ) dθ = [θ] from 2π/3 to π")
  shows("E = Σ_(i=1)^6 1/i and ∫_α^β r dθ", "E = Σ[i=1 to 6] 1/i and ∫[α to β] r dθ")
})

test("asterisks used to multiply, which would turn into italics", () => {
  shows("3(4*5 - 1*2) - 1(2*5 - 1*1)", "3(4×5 - 1×2) - 1(2×5 - 1×1)")
  shows("2pi*r^2 + 2*pi*r*15 = 200pi", "2pi×r^2 + 2×pi×r×15 = 200pi")
  shows("C1*e^(2x) + C2*e^(3x), 5 * (2 + 1)", "C1×e^(2x) + C2×e^(3x), 5 × (2 + 1)")
  asWritten("**Answer: 5** and *see below*, V*(s) = 5.")
  asWritten("* first\n* second\n\n---\n\n5**2")
})

test("a bracket of a formula does not run into the next and make a link", () => {
  shows("$\\int_0^1(1-x^2)\\,dx = 2/3$", "∫[0 to 1] (1-x²) dx = 2/3")
  shows("$\\sum_{k=1}^{10}(2k-1) = 100$", "Σ[k=1 to 10] (2k-1) = 100")
  shows("∫_0^1(1-x^2) dx", "∫[0 to 1] (1-x^2) dx")
  shows("$\\lim_{x \\to 0}(1+x)$ and $\\max_{i}[a_i]$", "lim[x → 0] (1+x) and max[i] [a_i]")
  shows("$\\begin{bmatrix} 1 & 2 \\end{bmatrix}(3)$", "[1, 2] (3)")
  shows("$E[X](1-p)$ and $\\left[x\\right](y)$", "E[X] (1-p) and [x] (y)")
  shows("$\\int_0^1$(x) over [a]$(b)$", "∫[0 to 1] (x) over [a] (b)")
  shows("$[a]*b$", "[a]×b")
})

test("a line of a formula does not become a list, a quotation or a heading", () => {
  shows("So:\n$- 3 \\times 4 = -12$", "So:\n− 3 × 4 = -12")
  shows("Then:\n$> 0$ for all x", "Then:\n\\> 0 for all x")
  shows("$$\nS = 1 \\\\ + 2\n$$", "S = 1 \n \\+ 2")
  shows("$$\n\\begin{aligned} y &= 1 \\\\ &\\quad - 2 \\end{aligned}\n$$", "y = 1\n− 2")
  shows("$\\#$ of ways: 6", "\\# of ways: 6")
  shows("$1$. First", "1\\. First")
  shows("The change is\n$-3$.", "The change is\n-3.")
  shows("- a list item with $x_1 = 2$", "- a list item with x₁ = 2")
  asWritten("- a list\n> a quotation\n# a heading\n1. one\n+ two")
})

test("drawn as the window draws it, nothing of a formula is lost", async () => {
  const React = (await import("react")).default
  const { default: Markdown } = await import("react-markdown")
  const { renderToStaticMarkup } = (await import("react-dom/server")).default
  const drawn = (written) =>
    renderToStaticMarkup(
      React.createElement(Markdown, { disallowedElements: ["img", "a"], unwrapDisallowed: true }, plainMaths(written))
    )
  for (const [written, kept] of [
    ["$\\int_0^1(1-x^2)\\,dx = 2/3$", "(1-x²)"],
    ["$\\sum_{k=1}^{10}(2k-1)$", "(2k-1)"],
    ["∫_0^1(1-x^2) dx", "(1-x^2)"],
    ["So:\n$- 3 \\times 4 = -12$", "− 3 × 4"],
    ["Then:\n$> 0$", "&gt; 0"],
    ["$$\nS = 1 \\\\ + 2\n$$", "+ 2"],
    ["$\\#$ of ways", "# of ways"]
  ]) {
    const html = drawn(written)
    assert.ok(html.includes(kept), `${written} drew ${html}`)
    assert.doesNotMatch(html, /<(ul|ol|blockquote|h[1-6]|hr)\b/)
  }
})

test("code is left as written", () => {
  asWritten("Use `x^{2}` or `$HOME/bin`.")
  asWritten("```latex\n$\\frac{1}{2}$\n```")
  asWritten("```\nstill being written \\frac{1}{2}")
})

test("an answer still being written does not turn into nonsense", () => {
  asWritten("so $\\frac{1}{")
  asWritten("x^{")
  asWritten("\\sqrt{x")
  asWritten("\\begin{pmatrix} 1")
})

test("ordinary writing is not touched", () => {
  asWritten("Use snake_case and 2^10 here, then see C:\\temp\\files.")
  asWritten("- **Answer: about 9,000**")
})
