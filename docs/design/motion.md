# Motion

There are no duration or easing variables. The motion kit is a set of classes and two components in `src/index.css` and `src/components/motion/`; those are the tokens. Use one of them. Never write a new `@keyframes` or an inline `transition` in a page.

## Rules

- **Only `transform` and `opacity` move.** The compositor runs them without a repaint (`src/index.css:442`). Never animate `width`, `height`, `top`, `left` or `margin`. A bar grows with `scaleX` or `scaleY`, not `width`.
- **Every animation stops under reduced motion.** The kit classes live inside `@media (prefers-reduced-motion: no-preference)`, so they do it themselves. Overlays keep their fade and lose the zoom and slide (`src/index.css:398`). Motion driven from JavaScript checks `useReducedMotion()`; Tailwind animation classes take the `motion-safe:` prefix.
- **Nothing in a ledger or settings screen runs longer than 450ms.** The one exception is `Bell` at 900ms, which plays once per device.
- **Entering motion eases out**: `cubic-bezier(0.23, 1, 0.32, 1)`. Overshoot is only for bars, which have a baseline to bounce against.
- **Things used many times a day stay under 200ms.** The month picker's popover is 160ms for that reason (`src/index.css:436`).

## The kit

| Need | Use | Duration | How |
| --- | --- | --- | --- |
| Press feedback | Built into `Button`: `active:scale-[0.97]` | instant | Nothing to add |
| Overlay open and close | Built into `Dialog` and `AlertDialog` (fade and zoom), `Sheet` and `BottomSheet` (slide) | 100ms, 200ms for `Sheet` | Nothing to add |
| Popover grows from its trigger | `menu-grow`, built into `PopoverContent` | 160ms | Nothing to add |
| Rows of a list rise in when it first shows | `useSettleIn(ref, selector, key)` from `src/lib/useSettleIn.ts` | 240ms, staggered over 150ms | Call the hook. Never add `settle-row` by hand: the hook removes it after, so it does not replay |
| A bar grows from its baseline | `bar-grow-x`, `bar-grow-y` | 450ms, `--i` × 25ms stagger, capped at 12 | Add the class, set `--i` to the bar's index |
| A figure changes in place | `RollingNumber` | 320ms per digit | See [money.md](money.md) |
| A good-news line | `Bell` | 900ms, once per device | `<Bell once="storage-key" />` |
| Work going on out of sight | `LiveDot` | loops, still under reduced motion | See [feedback.md](feedback.md) |
| The microphone is on | `ListeningWave` | loops, still under reduced motion | Show it only while listening. It does not follow the voice, so never describe it as a level. It draws on a canvas: the one effect here that repaints |
| A row that scrolls sideways fades at the cut edge | `scroll-fade-x` | scroll-driven | Add the class to the scroller. Built into `SegmentedTabs` |
| Swipe a row to delete | `SwipeToDelete` | spring | See [layout.md](layout.md) |

`pop-in` is defined (`src/index.css:463`) and has 0 call sites. `shake`, `recap-fill`, `screen-loading` and the `bento-tile` rules each belong to one screen (passcode pad, recap, route loading bar, features page). Never reuse them elsewhere.

```tsx
// Correct — src/components/BudgetBars.tsx:44
<div className="bar-grow-x h-full" style={{ "--i": index } as CSSProperties}>

// Incorrect — animates layout, and runs under reduced motion
<div className="h-full transition-[width] duration-500" style={{ width: `${pct}%` }}>
```

## What do I use?

```
Does the motion tell the person something they can't see otherwise
(a value changed, a list arrived, work is going on)?
 ├── No → no animation
 └── Yes
      ├── A control or overlay from src/components/ui? → already animated, add nothing
      ├── A number changing in place? → RollingNumber
      ├── A list of rows appearing? → useSettleIn
      ├── A bar or meter filling? → bar-grow-x / bar-grow-y
      ├── Background work with no visible progress? → LiveDot
      ├── The microphone is on? → ListeningWave
      └── None of these → no animation. A new effect is a change to src/index.css, not a page
```

## Transitions on hand-built elements

A raw `<button>` or row that changes colour on hover uses `transition-colors` and nothing else (`src/components/shell/misc.tsx:101`). No duration class: the Tailwind default of 150ms is the app's hover speed.

Theme changes land in one step. `src/lib/theme.ts` adds `no-transitions` to `<html>` while it swaps the theme, so no component fades between light and dark. Never add a transition on `background-color` to a page wrapper to "smooth" the theme switch.

## framer-motion

`framer-motion` is 140 KB. It is kept out of the first load: `SwipeToDelete` lazy-loads the file that needs it (`src/components/shell/SwipeToDelete.tsx:10`).

- Never import `motion` or `animate` from `framer-motion` in `src/components/shell/AppShell.tsx` or in anything it imports directly.
- A gesture (drag, swipe) is the only reason to reach for it in the app. Enter and exit effects use the kit above.
- `useReducedMotion` from `framer-motion` is the reduced-motion check for JavaScript-driven motion (`src/components/motion/RollingNumber.tsx:17`).

## Sound and haptics

Motion that marks a person's own action can carry a sound from `src/lib/sound.ts` (`play`, `playTicks`). Nothing plays on load: `Bell` rings only when tapped, and `RollingNumber` ticks only with `ticks` set by a caller whose change follows a tap.
