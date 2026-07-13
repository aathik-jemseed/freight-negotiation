import { mastraClient } from "@/lib/mastra-client";
import { CARRIER_MEMORY_TEMPLATE } from "@/lib/carrier-memory-template";

export { CARRIER_MEMORY_TEMPLATE };

// The Mastra agent that owns the carrier working-memory config (resource-scoped
// Markdown template). This string is the registered key / id in src/mastra/index.ts
// and is passed as `agentId` for every working-memory call.
export const CARRIER_AGENT_ID = "carrierAgent";

// Working memory is resource-scoped and keyed by carrier id. For resource scope,
// Mastra ignores threadId when reading/writing (it operates on the resource
// record), so we reuse the carrier id as a stable placeholder thread id.
const memoryKey = (carrierId: string) => ({
  agentId: CARRIER_AGENT_ID,
  threadId: carrierId,
  resourceId: carrierId,
});

// Shape returned by the Mastra working-memory endpoint (typed `unknown` by the client).
type WorkingMemoryResult = {
  workingMemory: string | null;
  workingMemoryTemplate?: { format: string; content: string } | null;
  source?: string;
  threadExists?: boolean;
};

// Reads a carrier's stored working memory. Returns the raw string (or null when
// unset) plus the template so callers can offer it as a starting point.
export async function getCarrierMemory(
  carrierId: string,
): Promise<{ workingMemory: string | null; template: string }> {
  const result = (await mastraClient.getWorkingMemory(
    memoryKey(carrierId),
  )) as WorkingMemoryResult;

  return {
    workingMemory: result?.workingMemory ?? null,
    template: result?.workingMemoryTemplate?.content ?? CARRIER_MEMORY_TEMPLATE,
  };
}

// The working-memory *write* endpoint requires the thread to exist first (reads
// don't). Working memory itself is resource-scoped, so this thread is just an
// anchor; creating it is idempotent enough that we ignore "already exists".
async function ensureCarrierThread(carrierId: string): Promise<void> {
  try {
    await mastraClient.createMemoryThread({
      agentId: CARRIER_AGENT_ID,
      threadId: carrierId,
      resourceId: carrierId,
      title: `Carrier ${carrierId}`,
    });
  } catch {
    // Thread already exists (or a transient error) — updateWorkingMemory below
    // surfaces any real problem.
  }
}

// Overwrites a carrier's working memory (Markdown templates use replace semantics).
export async function setCarrierMemory(
  carrierId: string,
  workingMemory: string,
): Promise<void> {
  await ensureCarrierThread(carrierId);
  await mastraClient.updateWorkingMemory({
    ...memoryKey(carrierId),
    workingMemory,
  });
}
