# dsh-pinrail-cli

The minimal interactive DSH profile used by Pinrail. It uses the dsh-base agent runtime with no Web profile, server, UI or browser bundle.

When the active profile provides DSH's `agent-preset-registry`, new sessions mount the registry's default preset and record its ID. Resumed sessions mount the latest preset recorded by the session. This lets a Pinrail profile use a PTC agent preset while remaining independent of the Web app. The CLI preserves preset-free profiles and leaves the choice of native or PTC tool execution to the profile composition.

Run `node scripts/install-profile.mjs --dsh <dsh-launcher>` to create the `pinrail` DSH profile and the manifest Pinrail uses for Start and Resume.

At the `dsh>` prompt, free text is sent to the agent. To leave the session, enter `exit`, `quit`, `/exit` or `/quit`, or press Ctrl-D or Ctrl-C at an empty prompt. Ctrl-C clears typed input first; while a turn is running it cancels the turn. The session is flushed before DSH exits and can be resumed with `--resume`.
