import { Agent } from "@mastra/core/agent";
import { Memory } from "@mastra/memory";

import { CARRIER_MEMORY_TEMPLATE } from "../../lib/carrier-memory-template";

// Owns the per-carrier working-memory "profile" used to pick and negotiate with
// carriers. Working memory is resource-scoped (keyed by carrier id) so a single
// profile persists per carrier independent of any conversation thread. The Memory
// instance inherits the Mastra instance storage (LibSQL), which supports the
// resource-scoped `mastra_resources` table.
//
// The `id` matches its registration key in src/mastra/index.ts so it is passed
// unambiguously as `agentId` to the client's get/updateWorkingMemory calls.
export const carrierAgent = new Agent({
  id: "carrierAgent",
  name: "Carrier Agent",
  instructions: `You maintain and use a freight carrier's profile ("working memory") to help a freight broker pick carriers for a shipment and negotiate rates.

The profile follows this template:
${CARRIER_MEMORY_TEMPLATE}

Guidelines:
- Keep the profile accurate and concise. Only record facts that are stated or clearly implied — never invent lanes, rates, or performance figures.
- When you learn new information (a quote, transit time, negotiation behaviour, capacity, requirements), fold it into the matching section rather than appending duplicates. Keep the template's headings.
- When drafting outbound messages, use the profile to tailor tone and framing (e.g. reference their preferred lanes/equipment, prior relationship, and a sensible target rate), but do not fabricate history that isn't in the profile.`,
  model: "openai/gpt-5.4",
  memory: new Memory({
    options: {
      workingMemory: {
        enabled: true,
        scope: "resource",
        template: CARRIER_MEMORY_TEMPLATE,
      },
    },
  }),
});
