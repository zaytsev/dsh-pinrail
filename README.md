# dsh-pinrail

First-class DeepSeek Harness (DSH) support for Pinrail: a minimal terminal DSH agent profile that Pinrail can start, message and resume, with hooks for state, browser context, approvals and questions.

## What is here

- `packages/dsh-pinrail` — the DSH Host reporter. It sends session lifecycle, prompt, work, wait and turn-end reports to Pinrail through `pinrail hook deepseek-harness <event>`.
- `packages/dsh-pinrail-cli` — the minimal interactive terminal agent. It runs one DSH session with the base agent runtime (tools, skills, approvals, questions, persistence, settings and credentials), without the Web server, UI, browser bundle or HMR. It has a plain prompt, bracketed-paste input, terminal approvals and question answers, and no full-screen UI.
- `scripts/install-profile.mjs` — installs a DSH profile named `pinrail` (base + reporter + terminal agent), writes the launch manifest, and validates the profile. It copies the model/provider rows from the existing `web` profile so the terminal agent uses the same model configuration; it does not copy UI rows or secrets.
- `pinrail-adapter/` — the Pinrail 0.8.1 patch and instructions. It adds DSH registration, session detection, hook parsing, the manifest-based launcher, and Start/Resume/Messages plans.

## Setup

1. Apply the Pinrail patch and rebuild Pinrail (its runtime is shared by the CLI and desktop app):

   ```sh
   git clone --branch v0.8.1 https://github.com/forgeplane/pinrail /tmp/pinrail
   /path/to/repo/pinrail-adapter/apply-patch.sh /tmp/pinrail
   # Build the CLI and the desktop app with the project's normal Rust/Tauri build.
   # See pinrail-adapter/README.md.
   ```

2. Install the DSH profile. Pass the exact DSH launcher you run DSH with; the `dsh` on PATH may be a different version.

   ```sh
   node scripts/install-profile.mjs --dsh /path/to/dsh --home "${DSH_HOME:-$HOME/.config/dsh}"
   ```

   The script installs into a profile it created and refuses to take over an existing profile of the same name without its marker. It writes `$DSH_HOME/pinrail/agent.json`, which Pinrail uses to launch the recorded `dsh --profile pinrail`.

3. Install Pinrail's skill. With the patched Pinrail, use **Settings › Agents › Connect** for DeepSeek Harness. It writes `$DSH_HOME/skills/pinrail`; the DSH profile uses the same DSH home. Until the patched app is available, copying Pinrail's `skill/` directory to `$DSH_HOME/skills/pinrail` is equivalent.

4. In Pinrail, start a new DeepSeek Harness session (the New session control, a work item, or `pinrail start deepseek-harness`), or resume an existing session from the `pinrail` profile.

### Model credentials

The terminal profile uses DSH's normal model selection and credentials. Run DSH's setup with the same model configuration as your Web profile; the installer copies the `agent-default-model` and `llm-*` rows from `profiles/web/cordis.patch.yml` when present. If your model route uses an environment key (for example `DEEPSEEK_API_KEY`), the Pinrail process must inherit it or the key must be stored through DSH's credential service. Pinrail launched from a desktop environment may not inherit shell exports.

## How it works

- The reporter reports `started`, `prompt`, `queued`, `working`, `needs_input`, `turn_ended` and `ended` events with `protocol: 1`, `pid` and `cwd`. Pinrail's hook command stamps the event, origin and process and posts it through the existing report API.
- The reporter registers a `pinrail` tool that runs the Pinrail CLI directly, without a shell or command timeout, for commands such as `pinrail submit change-map --wait` and `pinrail ask`. It passes `DSH_SESSION_ID` and the session working directory, and returns the exit code, stdout and stderr. Its description tells agents to use it instead of bash for every Pinrail command, even when the Pinrail skill shows shell examples, so review and question waits are not cut off by the shell timeout.
- Set `pinrailTool: false` in the reporter's `dsh-pinrail` row config to disable registering the `pinrail` tool; it defaults to `true`.
- A prompt report can return Pinrail browser context. The reporter injects it as an extra user-role context message in the same step, using DSH's pre-step decision.
- When the profile composes DSH's `agent-preset-registry`, the terminal app resolves and mounts the profile's default preset for new sessions and records that preset in the session metadata. Resume resolves and mounts the session's latest recorded preset. Profiles without a preset registry continue to use their deployment-wide composition.
- Tool execution is selected by the DSH profile, not by the Pinrail reporter. A profile can enable PTC at the deployment scope or through a preset such as `ptc`; Pinrail's terminal app composes and preserves that choice without installing tools or an executor itself.
- The reporter tracks user-question and approval waits from both native `tool/call` events and PTC nested dispatch events, so PTC sessions still show Pinrail's waiting state. The terminal transcript also prints each nested PTC call beneath its top-level `run_code` call.
- Pinrail types messages into the terminal when the agent is idle. The terminal app enables bracketed paste, preserves multiline pastes, and the reporter's `prompt` report confirms receipt. At the `dsh>` prompt, `exit`, `quit`, `/exit`, `/quit`, Ctrl-C at an empty prompt and Ctrl-D at an empty prompt flush the session and leave DSH; Ctrl-C while a turn runs cancels that turn.
- Start and Resume use the launch manifest. Start passes the task as `--task`, so Pinrail does not have to type a work-item prompt. Resume adopts the named DSH session in this profile.
- All other Pinrail features remain Pinrail's own skill and CLI: reviews, questions, work items, browser automation and delegation. DSH's shell has `DSH_SESSION_ID`; the Pinrail registry entry uses it, so commands from DSH attach to the session.

## Limits

- The `pinrail` profile is not the DSH Web profile. It has no Web server, client, UI, browser bundle or HMR.
- Pinrail's Start and Resume target sessions in the `pinrail` profile. Resume can restore a session's recorded agent preset only when that preset ID and its services are composed by the active profile. The example Web profile's PTC sessions therefore require a compatible `ptc` composition in the `pinrail` profile.
- The terminal client is line-oriented, not a full-screen TUI. Approvals and user questions use simple terminal prompts. Rich Markdown and image rendering in questions is not provided.
- Pinrail does not parse DSH session logs as transcripts. Turn excerpts come from the reporter's hook reports.
- Messages to sessions Pinrail did not start use Pinrail's normal `pinrail status` delivery rather than terminal typing.
- The Pinrail patch targets v0.8.1. Rebuild both the CLI and app; rebuilding only the CLI enables hook parsing/session attribution but not the desktop Start/Resume UI.

## Verification

- Reporter unit test: `node --test packages/dsh-pinrail/test/reporter.test.js` (passes with Node 24).
- Terminal and preset-composition tests: `node --test packages/dsh-pinrail-cli/test/*.test.js` (passes with Node 24).
- Pinrail runtime tests: `cargo test -p pinrail-runtime --lib agents::dsh` and `--lib detect::tests` pass; `cargo check` passes for `pinrail-runtime` and the `pinrail` CLI. The existing Codex tests that need the `codex` binary fail in this environment for lack of that binary, unrelated to these changes.
- DSH manual run: the minimal profile started, created a DSH session, executed a real turn, and emitted `started / working / prompt / turn_ended` to a fake Pinrail command. A fresh profile and manifest installed successfully via the setup script.
- Not run here: a build/install of the patched Pinrail desktop app and a visual Start/Resume/Connect check in its UI. That requires rebuilding Pinrail from the patch and is the remaining integration check.
- The installed DSH launcher reports version `0.2.3-alpha.2` although its checkout is labelled 0.4.0-alpha.1. The plugin manifests accept both versions; the manual and profile tests above ran against the installed launcher.
