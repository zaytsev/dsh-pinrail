# Pinrail adapter patch

`pinrail-0.8.1-deepseek-harness.patch` adds DeepSeek Harness to Pinrail:

- registry entry `deepseek-harness` with `DSH_SESSION_ID` detection/session variable;
- a DSH hook adapter for protocol v1;
- manifest-based Start and Resume plans using the recorded DSH launcher and profile;
- bracketed-paste + Enter message submission;
- DSH-specific skill/config paths and readiness (manifest + installed profile);
- generated agent metadata and documentation.

Apply it to the v0.8.1 source:

```sh
git clone --branch v0.8.1 https://github.com/forgeplane/pinrail /tmp/pinrail
./apply-patch.sh /tmp/pinrail
```

Build and install both the CLI and the desktop app using Pinrail's normal build. For the CLI:

```sh
cd /tmp/pinrail/cli
cargo build --release
```

The patch was compiled and tested in this workspace with:

```sh
cd /tmp/pinrail/desktop
cargo check -p pinrail-runtime
cargo test -p pinrail-runtime --lib agents::dsh
cargo test -p pinrail-runtime --lib detect::tests
cd /tmp/pinrail/cli
cargo check
```

The hook events expected from the DSH plugin are documented in `packages/dsh-pinrail/index.js`; the session id is read from `DSH_SESSION_ID`. The launcher manifest is `$DSH_HOME/pinrail/agent.json` (`protocol: 1`, absolute `dsh`, `profile`). Start and Resume are offered only when that manifest and the named profile exist.
