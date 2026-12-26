<a href="https://extension.js.org" target="_blank" rel="noopener noreferrer"><img src="https://img.shields.io/badge/Powered%20by%20%7C%20Extension.js-0065e6" alt="Powered by Extension.js" align="right" /></a>

# _ref-ai-claude

> Adds a sidebar panel where you can chat with Claude about the page you are viewing.

## Commands

### dev

Run the extension in development mode. Target a browser with `--browser`:

```bash
npm run dev
npm run dev -- --browser=firefox
npm run dev -- --browser=edge
```

### build

Build for production. Convenience scripts target each browser:

```bash
npm run build           # Chromium (default)
npm run build:firefox
npm run build:edge
```

### preview

Preview the production build in the browser:

```bash
npm run preview
```

## Load the build by hand

Each build command writes its own folder, and that is the folder to load:

| Command | Folder | Where to load it |
| --- | --- | --- |
| `npm run build` | `dist/chromium` | `chrome://extensions`, turn on Developer mode, Load unpacked |
| `npm run build:firefox` | `dist/firefox` | `about:debugging#/runtime/this-firefox`, Load Temporary Add-on, pick `manifest.json` |
| `npm run build:edge` | `dist/edge` | `edge://extensions`, turn on Developer mode, Load unpacked |

## Learn more

[Extension.js docs](https://extension.js.org).
