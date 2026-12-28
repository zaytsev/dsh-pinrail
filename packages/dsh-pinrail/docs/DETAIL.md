# Pinrail

Reports DSH session state to Pinrail through its local hook command and supplies Pinrail browser context to the first step of a turn.

Install this bundle in a DSH profile whose sessions should appear in Pinrail. Pinrail must have its DeepSeek Harness adapter (`pinrail hook deepseek-harness`) installed, and the `pinrail` command must be available to DSH.

The plugin does not install Pinrail's skill, start a server, or add model tools. Install and connect Pinrail's skill from Pinrail, and run Pinrail's reviewed CLI commands from the shell.

The reporter tracks `ask_user_question` waits for both native top-level calls and PTC sub-calls. Native calls use `tool/call` and `tool/result` with a `callId`; PTC sub-calls use `tool/ptc-dispatch-start` and `tool/ptc-dispatch` with a `subCallId`. In both forms the nested tool name and parsed arguments are available when the call starts, so Pinrail can report the question or permission wait immediately and return to working state when that call settles. Tool execution itself remains owned by the DSH profile composition.
