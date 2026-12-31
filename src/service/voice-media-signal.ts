import {z} from 'zod';

// Only the authenticated desktop and its own host participate. Do not accept
// arbitrary SDP, candidate addresses, ICE servers or media from the renderer.
export const mediaSignal=z.strictObject({
 port:z.number().int().min(1024).max(65535),
 user:z.string().regex(/^[a-zA-Z0-9+/]{4,32}$/),
 password:z.string().regex(/^[a-zA-Z0-9+/]{22,64}$/),
 fingerprint:z.string().regex(/^(?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}$/)
});
export type MediaSignal=z.infer<typeof mediaSignal>;
