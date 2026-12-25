# Aether Link — Design System (`DESIGN.md`)

This document is the single source of truth for UI/UX craft across the Aether Link RAG workspace, grounded in `frontend/src/index.css`, `frontend/components.json`, and the `@al-edrisy/agentic-skills` craft process (`.skillsrc.json`: `CRAFT_LEVEL: 8`, `MOTION_INTENSITY: 4`, `VISUAL_DENSITY: 5`).

---

## 1. Product & Aesthetic Direction
- **Product:** Aether Link — document-grounded RAG chat, document management, OCR inspection, and admin observability (`User Health`, `Audit Log`, `ChromaDB Admin`).
- **Aesthetic:** Crisp, high-contrast **Obsidian-Zinc & Indigo-Violet** workspace (Light & Dark themes), unified with the ReUI sidebar and dot-matrix workspace stage. Clean editorial hierarchy, restrained glass only on floating overlays/drawers, tactile dark icon tiles for focal marks, and zero decorative gradient text or "AI slop" card clutter.
- **Guardrails:**
  - **Tokens over literals:** Never hardcode `zinc-*`, `slate-*`, `#fff`, or `bg-black/45` in components. Always use semantic Tailwind v4 tokens (`bg-card`, `bg-muted`, `bg-brand`, `text-foreground`, `text-muted-foreground`, `border-border`, `ring-ring`) mapped in `frontend/src/index.css`.
  - **One frame per overlay:** Modals (`Modal.tsx`, `Dialog`) and drawers (`DocumentDrawer.tsx`, `EvidenceInspector.tsx`) provide the outer surface and title. Child panels (`SourcesPanel`, `UploadPanel`) MUST support `embedded` mode so they never render a card-inside-a-card or duplicate header.
  - **Every interactive element has all states:** Default, hover, focus-visible (unified Cobalt `ring-ring`), active, disabled, loading, empty, and error states.
  - **Redesign replaces; refinement preserves:** When asked to *redesign* a surface, replace its composition (start from the named `@al-edrisy` registry block or a new layout structure). Do not ship polish on the old layout—before and after must differ at a glance.

---

## 2. Color Tokens (`frontend/src/index.css`)

| Semantic Token | Light (`:root`) | Dark (`:root[data-theme="dark"]`) | Usage |
| --- | --- | --- | --- |
| `--bg-canvas` / `bg-canvas` | `#ffffff` | `#09090b` | App viewport background |
| `--bg-stage` / `bg-stage` | `#f7f8fa` | `#0e0e11` | Inset dot-matrix stages & ReUI sidebar surface |
| `--bg-subtle` / `bg-muted` | `#f1f5f9` | `#1c1c21` | Subtle wells, secondary surfaces, code/metadata rows |
| `--bg-surface` / `bg-card` | `#ffffff` | `#141418` | Cards, modals, drawers, popovers |
| `--bg-hover` / `bg-accent` | `#f4f5f7` | `#1f1f26` | Hover states |
| `--stage-dot` | `rgb(15 23 42 / 9%)` | `rgb(255 255 255 / 10%)` | Subtle dot-matrix grid overlay on stages |
| `--text` / `text-foreground` | `#09090b` | `#f4f4f5` | Primary headings and body text |
| `--text-secondary` | `#52525b` | `#a1a1aa` | Secondary body copy, cited passages |
| `--muted` / `text-muted-foreground` | `#63636e` | `#9ca3af` | Labels, timestamps, helper text (WCAG AA >= 4.5:1) |
| `--ink` / `bg-ink` | `#111318` | `#f4f4f5` | Monochrome high-contrast primary action & active dots |
| `--tile-dark` | `#111318` | `#18181d` | Tactile glossy app-icon & hub tiles (`--shadow-tile`) |
| `--accent` / `bg-brand` | `#4f46e5` | `#6366f1` | Indigo primary CTAs, active pills, focus rings |
| `--accent-text` / `text-info` | `#4f46e5` | `#a5b4fc` | Links, inline citations |
| `--beam-start` / `--beam-stop` | `#4f46e5` / `#9333ea` | `#818cf8` / `#c084fc` | Chromatic light packets & bloom on `AnimatedBeam02` |
| `--highlight-bg` / `--highlight-text` | `#fef08a` / `#111827` | `rgb(250 204 21 / 24%)` / `#fef9c3` | `<mark class="source-highlight">` in cited passages |
| `--success` / `--warn` / `--danger` | `#156947` / `#854d0e` / `#b42318` | `#4ade80` / `#fbbf24` / `#f87171` | Status badges, alerts, destructive actions |
| `--border` / `--border-strong` | `#e4e4e7` / `#d4d4d8` | `#24242b` / `#34343e` | Hairline dividers and interactive outlines |

---

## 3. Typography & Spacing
- **Font Families:** `"Manrope"` (`--font-sans`) for UI & headings; system monospace (`--font-mono`) for SHA-256 hashes, timestamps, counts, and code.
- **Scale:** `--text-xs` (`0.75rem`), `--text-sm` (`0.84375rem`), `--text-base` (`0.9375rem`), `--text-lg` (`1.125rem`), `--text-xl` (`1.5rem`).
- **Numeric alignment:** Always apply `tabular-nums` to counts, percentages, file sizes, timestamps, and table numbers.
- **Spacing & Radii:** 4px/8px grid (`--space-1` to `--space-12`); `--radius-surface` (`10px`), `--radius-button` (`8px`), `--radius-badge` (`6px`), `rounded-2xl` for modals.

---

## 4. Component & Pattern Standards
- **Auth surface (`/login`):** Full-viewport 50/50 split layout: pure `bg-canvas` left sign-in pane (quiet top bar with `Home` + compact `ThemeSwitch variant="menu"`, tactile dark Aether Link app badge, `Welcome back`, tactile Google sign-in button with left-docked dark icon chip, sole-provider note, footer) paired with an inset `rounded-[24px]` dotted right stage (`bg-[var(--bg-stage)]` + `.auth-dot-stage`) hosting `AetherPipelineHub` (3×3 architecture constellation connected via `@al-edrisy/animated-beam-02` + interactive 3-dot stage switcher).
- **Registry:** `@al-edrisy` (`https://al-edrisy.com/r/{name}.json`) + `shadcn` (`new-york` style, `lucide-react` icons) configured in `frontend/components.json`.
- **Animated Connectors (`@al-edrisy/animated-beam-02`):** Use only to visualize genuine data-flow relationships between DOM nodes, always with deterministic `seed`, `--beam-start` / `--beam-stop` tokens, and `useReducedMotion()` fallback.
- **Close Buttons (Modals & Drawers):** Always `<Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground">` with a single `X` icon and Cobalt focus ring. Never mix `.ws-icon-btn` squares with circular modal close buttons.
- **Action Hierarchy in Drawers:**
  1. Primary action (`View document` / `Download`): `variant="brand"` (single primary CTA).
  2. Secondary actions (`Rename`, `Replace file`, `Publish`): `variant="outline"`.
  3. Destructive action (`Delete document`): Separated below a `border-t border-border` divider using `variant="outline"` with `border-destructive/30 text-destructive hover:bg-destructive/10` (avoid heavy full-width solid red blocks competing with primary actions).
- **OCR & Cited Passages:** Raw OCR delimiters (`##`) must be formatted into clean line breaks (`whitespace-pre-line`) before display, and supporting highlights must render with `<mark className="source-highlight">` using `--highlight-bg` / `--highlight-text`.
- **Motion:** Restrained, purposeful curves (`--duration-fast: 140ms`, `--duration-base: 180ms`, `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)`, `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`). Gate hover effects behind `(hover: hover) and (pointer: fine)`, add subtle `:active` press scale (`0.97–0.985`), and honor `prefers-reduced-motion`.

---

## 5. Quality & Verification Gate
Before any UI change is considered complete:
1. **Typecheck & Build:** `cd frontend && npm run build` (`tsc && vite build`) passes with 0 errors.
2. **Unit & Component Tests:** `cd frontend && npm test -- --run` passes all test suites.
3. **Edge-case & Anti-Slop Review:** Audit against `@al-edrisy/agentic-skills` (`ui-craft`), `impeccable`, and `break-ui` (long filenames, missing metadata, 0 items, light & dark contrast, keyboard focus order).
