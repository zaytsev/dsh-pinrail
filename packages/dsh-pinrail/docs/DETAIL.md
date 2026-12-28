# Pinrail

Reports DSH session state to Pinrail through its local hook command and supplies Pinrail browser context to the first step of a turn.

Install this bundle in a DSH profile whose sessions should appear in Pinrail. Pinrail must have its DeepSeek Harness adapter (`pinrail hook deepseek-harness`) installed, and the `pinrail` command must be available to DSH.

The plugin does not install Pinrail's skill, start a server, or add model tools. Install and connect Pinrail's skill from Pinrail, and run Pinrail's reviewed CLI commands from the shell.
