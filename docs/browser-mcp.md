# Driving your own browser with browser-mcp (experimental)

The default driver starts a clean Chromium for every rat. For flows behind a login, labrats can instead
drive **your own Chrome or Edge** (your profile, your sessions) through
[browser-mcp](https://github.com/Taiizor/browser-mcp).

## How it differs from the default driver

| | Playwright (default) | browser-mcp |
|---|---|---|
| Logins | `--storage-state` file | whatever you are logged into |
| Accessibility tree | Chromium's own | approximated from the DOM |
| Blocks form submissions on other hosts | yes, unless `--allow-submit` | cannot; refuses non-local sites without `--allow-submit` |
| Fake-button detection | inline, React/Vue props and real event listeners | inline and React/Vue props only |
| Focus visibility | pixel comparison | outline / box-shadow styles |
| Keys (`press`) | real key events | real key events through `trusted_key` (Trusted Input); with it switched off, emulated, so Escape cannot close a native `<dialog>` |
| Several rats at once | yes, isolated contexts | yes, one tab each; screenshots take turns |
| Replay video (`--video`) | yes | no |
| Screenshots | the viewport | the emulated viewport through `cdp_send` (Power); without it, the whole window |
| Voice-control label check, thrown-away focus | tested | the same in-page scripts through `js_evaluate`; not yet run against the extension |

## Try it

1. Install browser-mcp and its extension, start your MCP client once so the bridge is running, and keep
   the browser open.
2. In the extension popup, switch on everything labrats needs. `js_evaluate` and `cdp_send` are in the **Power**
   category, which browser-mcp 0.4.2 and later leave off on a new install: labrats refuses to send a rat
   without it, since every page would look empty. Power lets an agent run any code in your pages, so switch it
   off again when you are done. `trusted_key` (**Trusted Input**) is optional but makes keys real. If you use the
   **Sites** tab, it must allow the site under test. Then check:

   ```sh
   labrats doctor --browser-mcp
   ```

   It names any action that is still switched off.
3. Run the demo shop and send one rat through it:

   ```sh
   labrats demo &
   labrats run start --url http://127.0.0.1:4173 --task "Buy the blue teapot" --driver browser-mcp
   labrats session start --persona grandma
   ```

   A new tab opens in your browser. Follow it with `labrats act …` as usual, then `labrats report`.

## Tested

`scripts/browser-mcp-e2e.ts` runs in CI against the real extension (loaded unpacked into Chromium) and the
real server: without Power no rat is sent; with it, a mouse user buys the teapot, a screen-reader user activates the `clickable` "Add to cart",
a keyboard user cannot click and cannot see focus, and on the fixed shop Escape closes the native dialog. Run it yourself with
`bun scripts/browser-mcp-e2e.ts <browser-mcp checkout>`; set `BROWSER_MCP_E2E_PORT=18765` when your own browser-mcp
is running, so the two do not meet on port 8765.

It was also run on Windows 11 from Windows PowerShell 5.1 with only Bun, in a desktop browser with a real
profile and Kaspersky web protection on, joining the bridge of an MCP client that was already running:
the same rats, the fixed shop bought with Tab and Enter (Escape closing its dialog), 1280×800
screenshots of the rat's own tab, grandma's 150% zoom, report and `compare`. All 19 checks passed.

## What to check in your own browser

- The tab gets the persona's viewport (grandma: 853×533 at 150% zoom) and network throttling.
- `observe` lists the same controls as the default driver for the demo shop
  (`clickable "Add to cart"`, `button "0"`, the promo modal).
- Screenshots in `.labrats/runs/<run>/sessions/<id>/shots/` show the rat's tab, not another one.
- `labrats end` closes the tab and removes the throttling.

Use a test account. On a real site, rats click and type for real.
