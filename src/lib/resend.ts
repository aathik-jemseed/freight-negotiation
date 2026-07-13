import { Resend } from "resend";

// Single shared Resend client. RESEND_API_KEY is read from the environment.
export const resend = new Resend(process.env.RESEND_API_KEY!);
