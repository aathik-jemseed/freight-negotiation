import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import {
  carrierNegotiationOutcomes,
  carrierOutreach,
  experimentalRunResponses,
} from "@/db/schema";
import { getCarrierMemory, setCarrierMemory } from "@/lib/carrier-memory";
import { mastra } from "@/mastra";

type ReflectionKind = "negotiation" | "service";

const reflectionSchema = z.object({
  reflection: z.string(),
  profile: z.string(),
});

const profileSchema = z.object({ profile: z.string() });

// A completed full-memory outcome owns one reflection per stage. The stored text
// lets a retry merge the same reflection instead of generating another one, and
// the reflected timestamp makes already completed actions no-ops.
export async function reflectCarrierOutcome(
  outcomeId: string,
  kind: ReflectionKind,
): Promise<void> {
  const [outcome] = await db
    .select()
    .from(carrierNegotiationOutcomes)
    .where(eq(carrierNegotiationOutcomes.id, outcomeId))
    .limit(1);
  if (!outcome) return;

  const existingReflection =
    kind === "negotiation"
      ? outcome.negotiationReflection
      : outcome.serviceReflection;
  const reflectedAt =
    kind === "negotiation"
      ? outcome.negotiationReflectedAt
      : outcome.serviceReflectedAt;
  if (reflectedAt || (kind === "service" && !outcome.serviceOutcomeRecordedAt)) {
    return;
  }

  try {
    const { workingMemory, template } = await getCarrierMemory(outcome.carrierId);
    const currentProfile = workingMemory?.trim() ? workingMemory : template;
    const qualitativeEvidence =
      kind === "negotiation"
        ? await loadQualitativeNegotiationEvidence(outcome)
        : [];
    let reflection = existingReflection;
    let updatedProfile: string;

    if (reflection) {
      const { object } = await mastra.getAgent("carrierAgent").generate(
        mergePrompt(currentProfile, reflection),
        { structuredOutput: { schema: profileSchema } },
      );
      updatedProfile = object.profile;
    } else {
      const { object } = await mastra.getAgent("carrierAgent").generate(
        reflectionPrompt(currentProfile, outcome, kind, qualitativeEvidence),
        { structuredOutput: { schema: reflectionSchema } },
      );
      reflection = object.reflection.trim();
      updatedProfile = object.profile;

      await db
        .update(carrierNegotiationOutcomes)
        .set(
          kind === "negotiation"
            ? { negotiationReflection: reflection }
            : { serviceReflection: reflection },
        )
        .where(
          and(
            eq(carrierNegotiationOutcomes.id, outcome.id),
            kind === "negotiation"
              ? isNull(carrierNegotiationOutcomes.negotiationReflection)
              : isNull(carrierNegotiationOutcomes.serviceReflection),
          ),
        );
    }

    const profile = updatedProfile.trim();
    if (!reflection || !profile) return;
    await setCarrierMemory(outcome.carrierId, profile);
    await db
      .update(carrierNegotiationOutcomes)
      .set(
        kind === "negotiation"
          ? { negotiationReflectedAt: new Date() }
          : { serviceReflectedAt: new Date() },
      )
      .where(eq(carrierNegotiationOutcomes.id, outcome.id));
  } catch {
    // Structured history is already durable. A later action retry can merge the
    // stored reflection if the model or local Mastra memory is temporarily down.
  }
}

function reflectionPrompt(
  currentProfile: string,
  outcome: typeof carrierNegotiationOutcomes.$inferSelect,
  kind: ReflectionKind,
  qualitativeEvidence: string[],
): string {
  return `Current carrier profile:
${currentProfile}

Completed ${kind} evidence:
${formatEvidence(outcome, kind, qualitativeEvidence)}

Write one concise reflection of at most 60 words containing only useful future negotiation or service evidence. Also return the FULL updated carrier profile with the same headings, merging the evidence into the appropriate sections. Do not invent facts or duplicate facts already present.`;
}

function mergePrompt(currentProfile: string, reflection: string): string {
  return `Current carrier profile:
${currentProfile}

Previously generated reflection that still needs to be merged:
${reflection}

Return the FULL updated carrier profile with the same headings. Merge this reflection into the appropriate sections without duplicating facts or inventing information.`;
}

function formatEvidence(
  outcome: typeof carrierNegotiationOutcomes.$inferSelect,
  kind: ReflectionKind,
  qualitativeEvidence: string[],
): string {
  if (kind === "service") {
    return [
      `- Lane: ${outcome.lane}`,
      `- Actual delivery duration: ${outcome.deliveryDurationDays == null ? "not recorded" : `${outcome.deliveryDurationDays} day(s)`}`,
      `- Required maximum transit: ${outcome.requiredMaxTransitDays == null ? "not recorded" : `${outcome.requiredMaxTransitDays} day(s)`}`,
      `- On time: ${formatBoolean(outcome.deliveryOnTime)}`,
      `- Cancelled after booking: ${formatBoolean(outcome.serviceCancelled)}`,
      `- Claim or service failure: ${formatBoolean(outcome.claimOrServiceFailure)}`,
      `- Unexpected surcharge: ${outcome.unexpectedSurchargeAmount == null ? "none recorded" : `${outcome.currency ?? "currency not recorded"} ${outcome.unexpectedSurchargeAmount}`}`,
      `- Notes: ${outcome.serviceOutcomeNotes?.trim() || "none"}`,
    ].join("\n");
  }

  const response = outcome.responseTimeSummary;
  return [
    `- Lane: ${outcome.lane}`,
    `- Currency: ${outcome.currency ?? "not recorded"}`,
    `- Result: ${outcome.terminalOutcome ?? "agreed"}`,
    `- Opening rate: ${outcome.openingRate ?? "not recorded"}`,
    `- Final observed rate: ${outcome.finalRate ?? "not recorded"}`,
    `- Agreed rate: ${outcome.acceptedRate ?? "none"}`,
    `- Total concession: ${outcome.totalConcession ?? "not available"}`,
    `- Concession percentage: ${outcome.concessionPct == null ? "not available" : `${(Number(outcome.concessionPct) * 100).toFixed(1)}%`}`,
    `- Rounds: ${outcome.rounds}`,
    `- Response time: ${response?.sampleCount ?? 0} sample(s), average ${response?.averageMinutes == null ? "not available" : `${response.averageMinutes.toFixed(1)} minutes`}, ${response?.nonResponseCount ?? 0} non-response(s)`,
    `- Qualitative observations: ${qualitativeEvidence.length ? qualitativeEvidence.join(" | ") : "none recorded"}`,
  ].join("\n");
}

async function loadQualitativeNegotiationEvidence(
  outcome: typeof carrierNegotiationOutcomes.$inferSelect,
): Promise<string[]> {
  if (outcome.outreachId) {
    const [outreach] = await db
      .select({ notes: carrierOutreach.replyNotes })
      .from(carrierOutreach)
      .where(eq(carrierOutreach.id, outcome.outreachId))
      .limit(1);
    return boundedNotes([outreach?.notes]);
  }
  if (!outcome.experimentalRunId) return [];

  const responses = await db
    .select({ notes: experimentalRunResponses.notes })
    .from(experimentalRunResponses)
    .where(
      eq(
        experimentalRunResponses.experimentalRunId,
        outcome.experimentalRunId,
      ),
    )
    .orderBy(asc(experimentalRunResponses.sequence));
  return boundedNotes(responses.map((response) => response.notes));
}

function boundedNotes(notes: Array<string | null | undefined>): string[] {
  return notes
    .flatMap((note) => (note?.trim() ? [note.trim().slice(0, 400)] : []))
    .slice(-5);
}

function formatBoolean(value: boolean | null): string {
  return value == null ? "not recorded" : value ? "yes" : "no";
}
