#!/bin/bash
cd /home/yyoncho/Sources/claude/simulator
echo 'Implement the clean pre-charging logic we agreed on:
1. Backup used ahead → max out hydro (dispatch + charge battery from spare hydro). Battery covers gap normally. No backup started for charging. The extra hydro displaces backup later.
2. Actual gap (unmet demand) ahead → preserve battery (use only if hydro+backup cant cover), hydro+backup cover current gap, backup at full power charges battery. Also pre-charge in surplus hours.
Remove all percentage-threshold logic (needsPrecharge, 80%, 95%). Fix the failing test. Run all tests. Commit.' \
  | claude --continue --print --verbose
