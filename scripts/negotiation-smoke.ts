// Solver acceptance test — reproduces the spec's worked example end to end using
// the pure solver (no LLM, no DB). Run with: node scripts/negotiation-smoke.ts
//
// Round 1: carrier opens £1,420 -> must counter at £1,240 (EU £326.75, beating
//          £1,200 £311.25, £1,280 £315.10, and reject £280).
// Round 2: carrier replies £1,300 -> must accept (EU £300 > counters and reject).

import { selectAction } from "../src/lib/negotiation/solver";
import type { GameParams } from "../src/lib/negotiation/types";

// A pickup date far enough out that deadline pressure does not scale round cost,
// matching the worked example's arithmetic (round cost = £5 * k).
const farPickup = new Date(Date.now() + 30 * 86_400_000)
  .toISOString()
  .slice(0, 10);

let failures = 0;
function check(label: string, got: unknown, want: unknown, tol = 0.5) {
  const ok =
    typeof got === "number" && typeof want === "number"
      ? Math.abs(got - want) <= tol
      : got === want;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: got ${JSON.stringify(got)}${ok ? "" : `, want ${JSON.stringify(want)}`}`);
  if (!ok) failures++;
}

function printEu(rows: { candidate: string; acceptProb: number; uS: number; eu: number }[]) {
  for (const r of rows) {
    console.log(
      `    ${r.candidate.padEnd(14)} P(accept)=${r.acceptProb.toFixed(2)}  U_S=${r.uS.toFixed(2)}  EU=${r.eu.toFixed(2)}`,
    );
  }
}

// ---- Round 1 --------------------------------------------------------------
console.log("Round 1 — carrier opens £1,420:");
const round1Params: GameParams = {
  typeBelief: { flexible: 0.6, marketAligned: 0.3, capacityConstrained: 0.1 },
  reservationRate: { mean: 1260, sd: 45 },
  concessionTendency: 0.051,
  serviceRisk: 0.04, // on-time 96% -> operational risk 0.04 * 1000 = £40
  memoryConfidence: 0.78,
  continuationValue: 280,
  acceptanceProbabilities: { "1200": 0.25, "1240": 0.55, "1280": 0.78 },
  strategyHint: "carrier concedes ~5% once shown market evidence",
};

const r1 = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200, 1240, 1280],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: round1Params,
  pickupDate: farPickup,
  hasAlternative: true,
});
printEu(r1.euTable);
check("action", r1.decision.action, "counteroffer");
check("proposed rate", r1.decision.proposedRate, 1240);
check("EU £1,200", r1.euTable.find((r) => r.rate === 1200)?.eu, 311.25);
check("EU £1,240", r1.euTable.find((r) => r.rate === 1240)?.eu, 326.75);
check("EU £1,280", r1.euTable.find((r) => r.rate === 1280)?.eu, 315.1);
check("accept £1,420 excluded (above ceiling)", r1.euTable.some((r) => r.candidate.startsWith("accept")), false);

// ---- Round 2 --------------------------------------------------------------
console.log("\nRound 2 — carrier replies £1,300:");
const round2Params: GameParams = {
  typeBelief: { flexible: 0.3, marketAligned: 0.6, capacityConstrained: 0.1 },
  reservationRate: { mean: 1295, sd: 30 },
  concessionTendency: 0.02,
  serviceRisk: 0.04,
  memoryConfidence: 0.84,
  continuationValue: 270,
  acceptanceProbabilities: { "1240": 0.2, "1280": 0.4 },
};

const r2 = selectAction({
  carrierQuote: 1300,
  candidateRates: [1240, 1280],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 2,
  params: round2Params,
  pickupDate: farPickup,
  hasAlternative: true,
});
printEu(r2.euTable);
check("action", r2.decision.action, "accept");
check("accepted rate", r2.decision.proposedRate, 1300);
check("U_S accept £1,300", r2.euTable.find((r) => r.rate === 1300)?.uS, 300);

console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
