# Pinrail terminal agent

A minimal interactive DSH profile used by Pinrail to start and resume DeepSeek Harness sessions. It keeps the base agent runtime, tools, skills, approvals, questions, settings and session persistence, and drops the Web server, UI, browser bundle and HMR.

Start it directly with `dsh --profile pinrail`, or let Pinrail pass the recorded DSH launcher and profile from the setup manifest. Type a message at `dsh> `; Pinrail may type messages while the agent is idle. Approvals and ask-user questions are answered in the terminal.

The setup command creates the profile and manifest. Pinrail's Connect installs its skill; this profile does not auto-install it.
