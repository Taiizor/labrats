# labrats in CI

`labrats auto` lets Claude play every rat through the Claude API, so it runs without an interactive
agent: in CI, on a schedule, or before a release.

```sh
ANTHROPIC_API_KEY=... npx labrats auto --url http://localhost:3000 --task "Buy the blue teapot" \
  --personas grandma,screen-reader,keyboard-only --fail-under 60
```

On your own machine you can sign in with `ant auth login` instead of setting a key.

- **Model:** `claude-opus-5-5` by default (`--model`), effort `medium` (`--effort`). Requests opt into
  Anthropic's server-side fallback, so a declined request is retried on the recommended model.
- **What Claude sees:** the same text the rats see, plus the screenshot of each look for sighted rats
  (`--no-images` sends text only; cheaper, but colour and layout problems go unnoticed).
- **Cost:** the conversation is cached as it grows, and token use is printed at the end and written to
  `.labrats/runs/<run>/auto.json` and to each session's `usage.json`. In a small experiment on the demo
  shop (`scripts/cost-experiment.ts`, 9 rats per setting), `--effort low` used about 40% fewer tokens per
  rat (58k instead of 97k) and found every high-severity issue, but its rats struggled and gave up less
  often, and that is part of what a run is for. With both `--effort low` and `--no-images`, 8 of 9 rats
  made it against 5 of 9: the defaults stay as they are.
- **Exit code:** with `--fail-under <percent>`, `auto` exits 1 when fewer rats succeed.
- **Success check:** `--success-url "/orders/*"` and `--success-text "Thank you"` name what only a finished task
  shows. labrats then checks by itself who made it; without them, a success is the rat's own word. The rats
  are not told.
- **Compare:** `labrats compare <before> <after> --fail-on-regression` exits 1 when clearly fewer rats
  make it (Fisher's exact test, p < 0.05) or when labrats measured a new high-severity barrier. Either side
  can be a run id or a report folder (`findings.json`), such as the report artifact of an earlier CI run.
- **Repeats:** `--repeat 3` plays each persona three times (three times the tokens), each time with its
  own seed. The report's Consistency section shows how often each one made it, and `labrats compare`
  says whether a change between two runs could be luck.

## GitHub Action

```yaml
name: User test
on:
  pull_request:
  push:
    branches: [main] # the baseline that pull requests are compared with

jobs:
  labrats:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
      actions: read # to download the baseline report from main
    steps:
      - uses: actions/checkout@v7
      - run: npm ci && npm run build
      - run: npm start & npx wait-on http://localhost:3000
      - uses: Taiizor/labrats@v0
        with:
          url: http://localhost:3000
          task: Buy the blue teapot
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          success-text: Thank you for your order # what only a finished task shows
          baseline: main
```

The action installs labrats from npm, sends the rats, uploads the report (HTML, Markdown, findings and
replays) as the `labrats-report` artifact, writes the summary to the job summary, comments it on the pull
request (updating its earlier comment), and fails the job under `fail-under`.

With `baseline: main`, a pull request is compared with the newest report this workflow uploaded on
`main`: the comparison goes into the job summary and the comment, and the job fails on a regression
(`fail-on-regression`, on by default). A regression is either clearly fewer rats making it, unlikely to
be luck, or a new high-severity barrier that labrats measured itself (a missing label, a fake button, a
keyboard trap...). New places where rats gave up or struggled are listed but do not fail the job on their
own: they come from the rats' judgement and vary from run to run. Until `main` has a report there is
nothing to compare with, and the step says so. This gates on change rather than on a fixed bar, so it
copes with AI rats varying from run to run; `repeat: 3` makes the test sharper.

Inputs: `url`, `task`, `anthropic-api-key` (required); `personas`, `model`, `effort`, `parallel`,
`repeat`, `fail-under`, `success-url`, `success-text`, `baseline`, `fail-on-regression`, `storage-state`, `allow-submit`, `comment`, `version` (empty: the labrats version the
action was released with; or an npm version; or the path to a tarball from `npm pack`), `github-token`. Outputs: `success-rate`, `report-dir`, `regressed`.

Use a release tag such as `@v0.3.0`, `@v0` for the latest 0.x release, or pin the action to a release's
commit SHA. `repeat`, `baseline` and `fail-on-regression` need labrats 0.2.0 or later (see the
[changelog](../CHANGELOG.md)); 0.1.1 ignores them with a warning. `success-url` and `success-text` need
0.3.0. A report made with 0.2.0 or earlier is no fair `baseline` for 0.3.0: run the workflow on that branch once
with the new version first.

The action needs labrats on npm (see [RELEASING.md](../RELEASING.md)). AI rats vary from run to run: gate
on a margin you have seen hold over several runs, not on a single result. `repeat: 3` makes each run a
rate in itself.
