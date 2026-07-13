// Dependency-free so it can be shared by both the Mastra agent (server bundle)
// and the Next.js working-memory helper without dragging one into the other's
// bundle. Suggested profile template: shown to the user (pre-filled) when a
// carrier has no memory yet, and given to the agent so it keeps a consistent
// structure. Markdown working memory uses replace semantics.
export const CARRIER_MEMORY_TEMPLATE = `# Carrier Profile

## Coverage & Equipment
- Preferred Lanes: [origin → destination pairs]
- Regions Served:
- Equipment Types: [dry van, reefer, flatbed, ...]
- Max Weight / Capacity:
- Capacity Notes: [seasonal / current availability]

## Pricing & Negotiation
- Typical Rate Level: [below / at / above market]
- Historical Quotes: [lane — $amount (date)]
- Target Rate / Ceiling:
- Rate Flexibility: [firm | negotiable]
- Negotiation Style: [e.g. quick to counter, holds firm, values volume]

## Performance & Reliability
- On-Time Rate:
- Reliability Notes: [claims, damage, communication]
- Loads Completed:
- Last Load Date:

## Relationship
- Priority: [preferred | backup | avoid]
- Special Requirements: [detention, appointments, lumper]
- Notes:
`;
