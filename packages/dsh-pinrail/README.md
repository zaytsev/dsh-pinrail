# dsh-pinrail

A DSH Host plugin that reports DeepSeek Harness sessions to Pinrail, returns Pinrail browser context at prompts, and registers a `pinrail` tool that runs the Pinrail CLI without a shell or command timeout.

Set `pinrailTool: false` in the plugin config to disable the `pinrail` tool registration.

This package is the reporter half of the integration. The minimal terminal agent is in `dsh-pinrail-cli`; the Pinrail adapter patch lives in `pinrail-adapter/`.

See [docs/DETAIL.md](docs/DETAIL.md).
