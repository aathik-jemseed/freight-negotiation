# AGENTS.md

CRITICAL: Load the `mastra` skill BEFORE any Mastra work. Never rely on cached knowledge — APIs change between versions.

## Rules

- Register all agents, tools, workflows, and scorers in `src/mastra/index.ts`
- Use the `dev` and `build` scripts from `package.json` instead of running `mastra dev` / `mastra build` directly

## Web app (Next.js)

App under `src/app` (App Router, Tailwind v4, pnpm). Data in Postgres via Drizzle:
schema in `src/db/schema.ts`, `DATABASE_URL` in `.env`, sync with `pnpm db:push`.

- shadcn/ui uses the **Radix** variant (`radix-nova`); the CLI defaults to Base UI, so keep
  `components.json` on radix. `src/components/ui/form.tsx` is hand-maintained (registry ships a stub).
- Verify with `pnpm exec tsc --noEmit` + `pnpm lint` (ESLint ignores `.mastra/**`).

## Resources

- [Mastra Documentation](https://mastra.ai/llms.txt)
- [Skills Discovery](https://mastra.ai/.well-known/skills/index.json)
- [shadcn/ui](https://ui.shadcn.com/llms.txt)
- [Drizzle ORM](https://orm.drizzle.team/llms.txt)
