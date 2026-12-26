# Working on this extension

This is a browser extension built with [Extension.js](https://extension.js.org). `src/manifest.json` is the source of truth: Extension.js compiles the files it names, so there is no bundler config to add.

## Commands

- `npm install` comes first. Then `npm run dev` opens a browser with the extension, reloads it on every edit and runs until stopped.
- `npm run build` writes a production build to `dist/chromium`.
- `npx extension build --browser=chrome,firefox --zip` writes a ZIP file for each store to `dist/`.

## Run and check it without opening a window

1. Run `npx extension doctor`. If a dev session is already running, use it and go to step 3.
2. Otherwise start `npx extension dev --allow-control` as a background process with `EXTENSION_HEADLESS=1` in its environment. To compile without any browser, use `--no-browser` instead.
3. Run `npx extension dev --wait --output json`. It starts nothing: it waits for that session to be ready, prints the result and exits. For a browser other than Chromium, pass the same `--browser` to every command.
4. Read runtime errors with `npx extension logs --level=error`. In an extension that runs code, `--allow-control` also allows `npx extension storage get`, and `npx extension open popup` (or `options`) when the manifest declares one.
5. Stop the background process you started when you finish.

## Rules

- Prefix a manifest key to limit it to some browsers, for example `"chromium:side_panel"` beside `"firefox:sidebar_action"`. `chromium:` covers Chromium-based browsers and Safari, `chrome:` and `edge:` only that one browser.
- Never run the extension on a person's own browser profile: do not pass `--profile`, and leave the profile to Extension.js.
- Never edit `dist/`. Change the source and build again.
- `npx extension docs` saves the Extension.js docs into the project. Online, start at https://extension.js.org/llms.txt.
