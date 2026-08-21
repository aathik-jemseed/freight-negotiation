# Freight Negotiation Dissertation Prototype

This prototype implements the Chapter 3 matched-case evaluation: an incumbent rule-based result, a Bayesian no-memory ablation, and the same Bayesian solver with persistent carrier memory. It favours researcher-entered evidence and deterministic calculations over production automation.

## Setup

Requirements: Node.js 20+, pnpm, and PostgreSQL.

```bash
pnpm install
cp .env.example .env
pnpm db:push
pnpm dev
```

Open `http://localhost:3000`. `pnpm dev` also starts Mastra Studio on `http://localhost:4111`. Use `pnpm db:push` after pulling schema changes; this prototype uses Drizzle schema push rather than a production migration process.

## Environment

Required for all runs:

- `DATABASE_URL`: PostgreSQL connection URL.
- `OPENAI_API_KEY`: used by the bounded Mastra game-construction and reflection agents. Bayesian pooling, updating, marginalisation, utility, and final action selection remain deterministic code.

Required only for live email mode:

- `RESEND_API_KEY`: sends carrier emails and retrieves received email bodies.
- `RESEND_WEBHOOK_SECRET`: verifies inbound Resend webhooks.
- `RESEND_INBOUND_DOMAIN`: creates the per-outreach reply address.
- `RESEND_FROM`: verified sender; defaults to `onboarding@resend.dev`.

Optional:

- `MASTRA_API_URL`: defaults to `http://localhost:4111`.
- `MASTRA_PLATFORM_ACCESS_TOKEN`: enables Mastra Platform observability export.

PostgreSQL stores shipments, matched conditions, decisions, approvals, messages, and outcomes. Local Mastra carrier working memory and traces are stored in `src/mastra/public/mastra.db`.

## Enter Portal Evidence

Obtain a quotation manually from the Maersk or Hapag-Lloyd public portal using shipment details that match the case. The application does not scrape either portal.

1. Create or edit a shipment.
2. Under **Point-in-time market evidence**, enter the comparable all-in `Low rate`, `Midpoint`, and `High rate`, the three-letter currency, portal source, and observation time in UTC.
3. For one portal quotation, enter the same amount in all three rate fields. For several comparable observations, enter their low, central benchmark, and high values.
4. Enter the case-study organisation's actual result under **Incumbent baseline**.
5. Save before starting either Bayesian condition. The evidence and commercial configuration are then frozen for the matched case.

Portal quotations are contemporaneous benchmarks, not definitive market ground truth. The deterministic lane-and-weight market heuristic is **demo-only** and is not valid evaluation evidence; the UI requires a complete manual portal snapshot before an experimental run can start.

## Execute The Three Conditions

Create the relevant carriers first, then open the shipment detail page.

1. **Incumbent baseline**: enter the actual company final rate and notes in the shipment form. This records the rule-based company outcome; the prototype does not simulate a generic incumbent rule engine.
2. **Bayesian no memory**: choose a carrier and start a manual run, or choose **Start live email run**. This condition can use current shipment, market, and within-negotiation evidence, but no cross-shipment carrier memory and no persistent write-back.
3. **Full memory**: execute the other Bayesian run using the same operating mode. The matched carrier/evidence set and solver are reused, while frozen carrier history and semantic memory are supplied to the constructor.

For the preferred manual evaluation mode, enter each observed quote, transit time, response latency, and notes. Review the generated recommendation, optionally edit the rate within the authorised ceiling, and approve or reject it. Then record the next quote, carrier acceptance, decline, or non-response. Human edits are stored as overrides without changing the original recommendation or expected-utility rationale.

For primary dissertation data, approve recommendations unchanged. Treat an edited rate or a rejected recommendation as a protocol deviation and exclude that case from the primary autonomous-system comparison; the decision audit CSV identifies both. Before starting each matched case, also confirm manually that the selected carrier can meet equipment, capacity, and contractual requirements not represented by the prototype's structured shipment fields.

Live email mode sends RFQs through Resend, classifies replies through the webhook, and pauses at the same human approval point before any accept or counteroffer is sent. Configure the Resend webhook to post to `/api/webhooks/resend`. The first Bayesian run fixes the execution mode, and the second condition must use the same mode.

After an agreement, enter realised delivery and service outcomes where available. Only completed full-memory outcomes are eligible to update persistent carrier memory for later shipments.

## Audit And Export

Every decision retains the two priors, confidence weight, pooled belief, previous posterior, observation likelihoods, current posterior, type-conditioned and marginal acceptance probabilities, utility components, authorised limits, recommendation, confidence, and rationale. Shipment pages show every live round in **Negotiation history** and preserve the separately executed human action.

Approvals created before the immutable recommendation fields were added are labelled `legacy_pre_immutable`; their earlier recommendation cannot be reconstructed if the old prototype overwrote it.

Use the **Evaluation** page or shipment detail page to download:

- **Results CSV**: one row per condition for completed matched cases, including savings and process/outcome measures.
- **Decision audit CSV**: one row per manual or live decision, including the full Bayesian/utility trace and recommendation-versus-override fields.

## Verification

```bash
pnpm exec tsc --noEmit
pnpm lint
pnpm negotiation:smoke
pnpm bayesian:smoke
pnpm evaluation:smoke
```

The smoke suites cover prior normalisation, linear pooling, Bayesian updating, type-marginal acceptance, utility penalties, terminal disagreement value, hard constraints, no-memory isolation, matched-condition evaluation, savings formulas, counteroffer acceptance, human overrides, and reflection eligibility.
