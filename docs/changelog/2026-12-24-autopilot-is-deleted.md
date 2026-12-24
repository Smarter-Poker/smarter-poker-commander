# Autopilot is deleted (2026-12-24)

The owner retired Agent Autopilot on 2026-09-17: the agent that owns a pull request merges it. The workflow stayed
behind and died on 2026-12-02, when GitHub began refusing `pull_request_target` in public repositories by default:
about 1,770 runs ended `startup_failure`, with no job and no log. The file and its helper script are gone.
`tests/unit/nothingMergesByItself.law.test.js` fails if a workflow merges by itself or waits for that event again.
