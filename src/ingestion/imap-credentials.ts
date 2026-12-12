import { isIP } from "node:net";
import { z } from "zod";

const hostnamePattern = /^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)(?:\.(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?))*$/i;

export const imapCredentialsSchema = z.object({
  host: z.string().trim().min(1).max(253).regex(hostnamePattern)
    .refine((value) => !isIP(value) && value.includes(".")),
  port: z.literal(993).default(993),
  user: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
  mailbox: z.string().trim().min(1).max(255).default("INBOX"),
}).strict();

export type ImapCredentials = z.infer<typeof imapCredentialsSchema>;
