# AGENTS.md

## Project

React Native 0.88.1 app (`HybridMessenger`), React 19.3, TypeScript. Single-package repo — no monorepo, no workspaces.

- Entry chain: `index.js` → `App.tsx` → `NewAppScreen` from `@react-native/new-app-screen` (renders the template `App.tsx`).
- No application source modules exist yet beyond the scaffold; feature code will live alongside `App.tsx` in the project root until a structure is chosen.

## Commands

- Dev server (Metro): `npm start`
- Run Android: `npm run android`
- Run iOS: `npm run ios` (requires CocoaPods first: `bundle install && bundle exec pod install`)
- Tests: `npm test`
- Lint: `npm run lint` (ESLint, `@react-native` config)

Notes:

- There is **no `typecheck` or `format` script**. Typecheck: `npx tsc --noEmit`. Format check: `npx prettier --check .` (config: `arrowParens: avoid`, `singleQuote: true`, `trailingComma: "all"`).
- Node.js `>= 22.11.0` required (see `engines` in `package.json`).
- iOS CocoaPods config lives in `.bundle/config` (`BUNDLE_PATH: "vendor/bundle"`).

## Testing

- Jest with `@react-native/jest-preset` (see `jest.config.js`); tests in `__tests__/`.
- Run a single test: `npx jest __tests__/App.test.tsx`.
- No coverage setup; `/coverage` is gitignored.

## Gotchas

- No CI workflows, pre-commit hooks, or lint-staged/typecheck-staged setup found — verify changes manually (`lint`, `tsc --noEmit`, `test`) before considering work done.
- The `yay/` directory is an untracked AUR helper source checkout, not part of the app.
- Prefer executable sources of truth (`package.json`, configs) over the README for commands; the README is the stock React Native template.

## Instruction sources

- No `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.cursor/rules/`, or `.github/copilot-instructions.md` currently exist.
- Repo-local OpenCode config (`opencode.json`) is not present; nothing is delegated there.
