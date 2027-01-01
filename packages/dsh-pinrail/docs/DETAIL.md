# Pinrail

Reports DSH session state to Pinrail through its local hook command, supplies Pinrail browser context to the first step of a turn, and registers a `pinrail` model tool that runs the Pinrail CLI directly without a shell or command timeout.

Install this bundle in a DSH profile whose sessions should appear in Pinrail. Pinrail must have its DeepSeek Harness adapter (`pinrail hook deepseek-harness`) installed, and the `pinrail` command must be available to DSH.

The `pinrail` tool takes the CLI arguments as a string array and runs the configured Pinrail command with the session's `DSH_SESSION_ID` and working directory. It has no timeout, so a review submission or question that waits for the person is not interrupted; cancellation kills the CLI process. The tool returns the exit code, stdout and stderr. Its description tells the model to use it instead of bash for every Pinrail command, even when the Pinrail skill shows shell commands such as `pinrail submit change-map --wait`; those examples translate directly to tokenized `args`. The plugin does not install Pinrail's skill or start a server. Install and connect Pinrail's skill from Pinrail, and use the `pinrail` tool for Pinrail's reviewed CLI commands.

Set `pinrailTool: false` in the plugin configuration to disable registering the `pinrail` tool; it defaults to `true`. The report hooks and browser context still work when the tool is disabled.

The reporter tracks `ask_user_question` waits for both native top-level calls and PTC sub-calls. Native calls use `tool/call` and `tool/result` with a `callId`; PTC sub-calls use `tool/ptc-dispatch-start` and `tool/ptc-dispatch` with a `subCallId`. In both forms the nested tool name and parsed arguments are available when the call starts, so Pinrail can report the question or permission wait immediately and return to working state when that call settles. Tool execution itself remains owned by the DSH profile composition.
