#!/usr/bin/env bash
# Registers the example workflows on a running engine and triggers them.
set -euo pipefail
BASE=${1:-http://localhost:3000}; KEY=${OPERATOR_API_KEY:-change-me}
H=(-H "x-api-key: $KEY" -H "x-operator-id: demo.lead" -H 'content-type: application/json')
id() { python3 -c 'import json,sys;print(json.load(sys.stdin)["'$1'"])'; }
TRIAGE=$(curl -s "${H[@]}" -X POST "$BASE/workflows" -d @examples/support-triage.json | id id)
REFUND=$(curl -s "${H[@]}" -X POST "$BASE/workflows" -d @examples/refund-with-approval.json | id id)
curl -s "${H[@]}" -X POST "$BASE/workflows/$TRIAGE/trigger" -d '{"from":"ada@example.com","subject":"Help","text":"My account was hacked, unauthorized transfers!"}'; echo
curl -s "${H[@]}" -X POST "$BASE/workflows/$TRIAGE/trigger" -d '{"from":"bo@example.com","subject":"Billing","text":"I was charged twice for my invoice"}'; echo
RUN=$(curl -s "${H[@]}" -X POST "$BASE/workflows/$REFUND/trigger" -d '{"reference":"RF-100","amount":75000,"customer":"Tunde"}' | id runId)
sleep 1; echo "refund run: $(curl -s "${H[@]}" "$BASE/runs/$RUN" | python3 -c 'import json,sys;print(json.load(sys.stdin)["run"]["status"])')"
curl -s "${H[@]}" -X POST "$BASE/runs/$RUN/decision" -d '{"approved":true,"note":"demo"}' > /dev/null
sleep 2; echo "after approval: $(curl -s "${H[@]}" "$BASE/runs/$RUN" | python3 -c 'import json,sys;print(json.load(sys.stdin)["run"]["status"])')"
echo "fraud desk inbox: $(curl -s "$BASE/sandbox/inbox/fraud-desk")"
curl -s "${H[@]}" "$BASE/metrics"; echo
