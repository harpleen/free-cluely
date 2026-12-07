// Text size and window size: what the user can change, and the limits.
// No Electron here, so that the rules can be tested on their own
// (scripts/test-sizing.mjs). WindowHelper and main.ts apply them.

// Text size, as a percentage of the normal size. It scales everything
// under the bar: the listening line, the panels, practice and the chat.
// The bar itself stays as it is, so that its buttons always fit.
export const TEXT_SIZES = [80, 90, 100, 110, 125, 140, 160] as const
export const DEFAULT_TEXT_SIZE = 100

// The window. The default is the size it used to settle at with a full
// chat. The smallest still shows every button on the bar and, at the
// largest text size with the listening line open, the text box and a few
// lines of an answer.
export const DEFAULT_WINDOW = { width: 612, height: 520 } as const
export const MIN_WINDOW = { width: 530, height: 350 } as const

export interface Size {
  width: number
  height: number
}
export interface Bounds extends Size {
  x: number
  y: number
}

// The edges a window can be dragged by. The top edge is the bar, which
// moves the window instead.
export type Edge = "left" | "right" | "bottom" | "bottom-left" | "bottom-right"
export const EDGES: readonly Edge[] = ["left", "right", "bottom", "bottom-left", "bottom-right"]

// A saved or asked-for text size, made one of the sizes offered: the
// nearest, or the normal size for anything that is not a number.
export function textSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_TEXT_SIZE
  let best: number = DEFAULT_TEXT_SIZE
  for (const size of TEXT_SIZES) if (Math.abs(size - value) < Math.abs(best - value)) best = size
  return best
}

// One step bigger (+1) or smaller (-1). At either end it stays put.
export function stepTextSize(current: number, step: 1 | -1): number {
  const at = TEXT_SIZES.indexOf(textSize(current) as (typeof TEXT_SIZES)[number])
  const next = Math.min(TEXT_SIZES.length - 1, Math.max(0, at + step))
  return TEXT_SIZES[next]
}

// A window size kept between the smallest allowed and the screen it is on.
export function fitSize(size: Size, area: Size): Size {
  const clamp = (value: number, low: number, high: number) =>
    Math.round(Math.min(Math.max(value, low), Math.max(low, high)))
  return {
    width: clamp(size.width, MIN_WINDOW.width, area.width),
    height: clamp(size.height, MIN_WINDOW.height, area.height)
  }
}

// A saved window size, if it is one; otherwise null (use the default).
export function savedSize(value: unknown): Size | null {
  if (!value || typeof value !== "object") return null
  const { width, height } = value as { width?: unknown; height?: unknown }
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0 && n < 20000
  return ok(width) && ok(height) ? { width: Math.round(width), height: Math.round(height) } : null
}

// Where the window goes while an edge is dragged: `start` is the window
// when the drag began, (dx, dy) how far the pointer has moved since. The
// opposite edge stays where it was, and the window stays inside `area`
// (the work area of its display) and no smaller than the smallest allowed.
export function dragEdge(start: Bounds, edge: Edge, dx: number, dy: number, area: Bounds): Bounds {
  let { x, y, width, height } = start
  const right = start.x + start.width
  if (edge === "right" || edge === "bottom-right") {
    width = Math.min(start.width + dx, area.x + area.width - start.x)
  }
  if (edge === "left" || edge === "bottom-left") {
    x = Math.max(start.x + dx, area.x)
    width = right - x
  }
  if (edge === "bottom" || edge === "bottom-left" || edge === "bottom-right") {
    height = Math.min(start.height + dy, area.y + area.height - start.y)
  }
  if (width < MIN_WINDOW.width) {
    width = MIN_WINDOW.width
    if (edge === "left" || edge === "bottom-left") x = right - width
  }
  height = Math.max(height, MIN_WINDOW.height)
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
}
