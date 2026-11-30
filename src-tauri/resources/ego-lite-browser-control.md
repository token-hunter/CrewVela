---
name: browser-control
description: Use the selected Ego Lite browser for authorized web tasks in CrewVela.
---

# Browser control with Ego Lite

When the user requests a browser task, run `ego-browser skill` and follow the guide provided by the installed version. Use its documented `ego-browser nodejs` launcher for browser operations.

Start a separate TaskSpace for each new user goal. Keep the TaskSpace ID in the conversation for later turns on the same goal. Read the current page snapshot before acting. If the user needs to sign in or take over, follow the guide's handoff procedure and wait for the user before resuming.

If `ego-browser` is unavailable, ask the user to install or open Ego Lite, finish setup, and restart CrewVela. If a browser action fails, report the failure and inspect the current page state before retrying. Keep this task in Ego Lite so it uses the selected browser and session.
