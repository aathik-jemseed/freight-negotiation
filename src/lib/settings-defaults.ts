// Dependency-free so it can be shared by both the Drizzle schema (server bundle)
// and the settings helper without dragging one into the other's bundle. These
// are the app-wide defaults for the single-row settings table: used as the DB
// read-fallback when no row exists yet, and as the seed values for a new row.

// The single settings row's fixed primary key. The app is single-user, so all
// reads/writes target this one id.
export const SETTINGS_ID = "default";

// Guidance the Carrier Communication Agent follows when drafting outbound emails.
export const DEFAULT_WRITING_STYLE = `Warm, professional, and concise. Lead with the lane. Be direct and respectful of the carrier's time, avoid jargon and filler, and sound like a real freight broker rather than a form letter.`;

// Name used to sign off rate-request emails.
export const DEFAULT_SIGN_OFF = "Freight Desk";
