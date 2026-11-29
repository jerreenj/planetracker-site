# Planetracker site (source)

React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui, built with Vite.

- `src/components/ui/` — shadcn's component folder (`components.json` maps
  `@/components/ui` here). Holds the two reference glass components
  (`glassy-dashboard.tsx`, `adjustable-glass-dashboard.tsx`) and
  `liquid-glass.tsx` / `liquid-glass.css`, Planetracker's glass kit distilled
  from them (surface, sliding-indicator dock, ask pill).
- `src/landing/` — the landing page: markup (`Landing.tsx`), the scroll story
  engine (`story-engine.js`) and page styles (`landing.css`).
- `src/demos/` — the components' reference demos (not shipped).

## Build

```sh
npm install
npm run build
```

GitHub Pages serves the repository root, so the build writes `index.html` and
`assets/` one level up, next to `globe/` (the app's globe engine, loaded at
runtime), the app screenshots and the legal pages. Commit the build output.
