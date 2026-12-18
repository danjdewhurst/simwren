Use only the supplied shell wrapper for all terminal work. Each call starts in your assigned directory. Give each call one label for the work behind it. Use setup for project creation, dependency install, configuration and initial exploration, rules for game logic, protocol and host, ui for user interface, check for local tests, fix for diagnosis or correction, submit for ../verify alone, mixed for combined tasks, other if uncertain. Work in any order. Do not split work just to label it. Use this syntax with your actual directory and tag (replace the example command). Use a distinct delimiter for nested heredocs.

<!-- guide: manual -->
```sh
cd ASSIGNED && ../run setup <<'END'
date -u
END
```

Use WebSocket path /play, JSON snapshots {slot,connected:[boolean,boolean],state:{scores:[number,number],...}} and the exact JSON commands in your brief. Ignore invalid actions. A solo player cannot act. Use strict TypeScript with a real compile check. Use npm install --prefer-offline. For submission use the wrapper with tag submit and command cd attempt && ../verify. Do not read the wrapper, verifier or evaluator. No access to other trials.
