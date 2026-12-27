import { TITAN_SERVERS, type Connect, type TitanMailbox, type TitanServer } from './titanMailSender.ts';

// Encrypted connection to Titan's mail servers (the certificate is always checked).
export const connectTls: Connect = (hostname, port) => Deno.connectTls({ hostname, port });
// What load_rev_titan_sender returned: null = this business doesn't send from Titan.
export const titanMailbox = (row: unknown): (TitanMailbox & { allowed: boolean }) | null => {
  const r = row as Record<string, unknown> | null;
  if (!r || typeof r.email !== 'string' || typeof r.password !== 'string' || typeof r.server !== 'string' || !Object.hasOwn(TITAN_SERVERS, r.server)) return null;
  return { email: r.email, password: r.password, server: r.server as TitanServer, senderName: typeof r.sender_name === 'string' ? r.sender_name : null, allowed: r.allowed === true };
};
