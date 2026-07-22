
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Mastra } from '@mastra/core/mastra';
import { PinoLogger } from '@mastra/loggers';
import { LibSQLStore } from '@mastra/libsql';
import { Observability, MastraStorageExporter, MastraPlatformExporter, SensitiveDataFilter } from '@mastra/observability';
import { weatherWorkflow } from './workflows/weather-workflow';
import { negotiationWorkflow } from './workflows/negotiation-workflow';
import { weatherAgent } from './agents/weather-agent';
import { carrierReplyAgent } from './agents/carrier-reply-agent';
import { carrierAgent } from './agents/carrier-agent';
import { carrierSelectionAgent } from './agents/carrier-selection-agent';
import { carrierCommunicationAgent } from './agents/carrier-communication-agent';
import { negotiationGameAgent } from './agents/negotiation-game-agent';

// The local LibSQL store needs an absolute, existing directory. `next dev` and
// `mastra dev`'s server load this module from different CWDs (project root vs
// `src/mastra/public`), so a plain relative path resolves to two different files.
// Per Mastra's "sharing the database with Studio" guidance, use one absolute path
// so both processes open the same DB (LibSQL/SQLite allows concurrent access).
const projectRoot = process.cwd().replace(/[/\\]src[/\\]mastra[/\\]public$/, "");
const localStoreDir = path.join(projectRoot, "src", "mastra", "public");
mkdirSync(localStoreDir, { recursive: true });


export const mastra = new Mastra({
  workflows: { weatherWorkflow, negotiationWorkflow },
  agents: {
    weatherAgent,
    carrierReplyAgent,
    carrierAgent,
    carrierSelectionAgent,
    carrierCommunicationAgent,
    negotiationGameAgent,
  },
  // Single LibSQL store for all domains (memory, workflows, observability).
  // LibSQL supports concurrent multi-process access, so `next dev` and
  // `mastra dev` can share it — unlike DuckDB, which locks the file per process.
  storage: new LibSQLStore({
    id: "mastra-storage",
    url: `file:${path.join(localStoreDir, "mastra.db")}`,
  }),
  logger: new PinoLogger({
    name: 'Mastra',
    level: 'info',
  }),
  observability: new Observability({
    configs: {
      default: {
        serviceName: 'mastra',
        exporters: [
          new MastraStorageExporter(), // Persists observability events to Mastra Storage
          new MastraPlatformExporter(), // Sends observability events to Mastra Platform (if MASTRA_PLATFORM_ACCESS_TOKEN is set)
        ],
        spanOutputProcessors: [
          new SensitiveDataFilter(), // Redacts sensitive data like passwords, tokens, keys
        ],
      },
    },
  }),
});
