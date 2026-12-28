# Pinrail terminal agent

A minimal interactive DSH profile used by Pinrail to start and resume DeepSeek Harness sessions. It keeps the base agent runtime, tools, skills, approvals, questions, settings and session persistence, and drops the Web server, UI, browser bundle and HMR.

Start it directly with `dsh --profile pinrail`, or let Pinrail pass the recorded DSH launcher and profile from the setup manifest. Type a message at `dsh> `; Pinrail may type messages while the agent is idle. Approvals and ask-user questions are answered in the terminal.

To leave the session, enter `exit`, `quit`, `/exit` or `/quit`, or press Ctrl-D or Ctrl-C at an empty prompt. Ctrl-C clears a partially typed line and re-prompts; while a turn is running, Ctrl-C cancels the turn instead. The CLI cancels a running turn, flushes the session, restores the terminal and exits cleanly. SIGTERM and EOF also shut it down. The persisted session can be opened later with `--resume`.

The setup command creates the profile and manifest. Pinrail's Connect installs its skill; this profile does not auto-install it.

## Agent presets and tool execution

The terminal app composes sessions through DSH's `agentPresets` service when the profile provides one. For a new session it resolves the registry's default preset, mounts that preset in the unpublished agent scope, and records the resolved ID in the session header. For `--resume` it reads the header and any later `agent-preset/selected` events, resolves the latest preset ID, and mounts it before the session can run. If a recorded preset is present but the active profile has no preset registry, resume fails instead of running under a different composition.

Profiles without `agentPresets` keep their former behavior: the session uses the profile's deployment-wide plugin composition. This is also how a profile can select PTC directly by enabling `@deepseek-ai/dsh-tool-executor-ptc` in place of the native executor.

The CLI does not mount or configure a tool executor itself. To use PTC with an agent preset, the profile must compose the PTC runtime and executor inside that preset and select it as the default (or record it on the session). The reporter plugin only reports lifecycle and wait state, so PTC programs and their nested tool calls pass through DSH's normal tool pipeline and session events.

The terminal transcript shows the top-level `run_code` call plus each nested PTC call from `tool/ptc-dispatch-start`, indented beneath it. Nested approvals look up the matching dispatch arguments by `subCallId`, so the terminal can show the command or path being approved instead of only the tool name.
