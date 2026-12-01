import { MAIL_OAUTH_CREDENTIALS_SCHEMA,type MailOAuthInput } from '../shared/mail-connectors-ipc-contract.js';
import type { z } from 'zod';

type OAuthCredentials=z.infer<typeof MAIL_OAUTH_CREDENTIALS_SCHEMA>;
export type MailOAuthApps=Partial<Record<MailOAuthInput['provider'],OAuthCredentials>>;
export type ResolvedMailOAuthInput=MailOAuthInput & OAuthCredentials;

/** Public official Gmail desktop client. Never ship a Client Secret. Outlook stays unconfigured until its official ID is delivered. */
export const OFFICIAL_GMAIL_OAUTH_CLIENT_ID='1002582231911-3g2t881j2cd27ooms7jr4qhkr624342n.apps.googleusercontent.com';

/** Read deployment settings in the host; only availability is exposed to settings. */
export function loadMailOAuthApps(env:NodeJS.ProcessEnv=process.env):MailOAuthApps {
 const gmailId=env.KTEAM_GMAIL_OAUTH_CLIENT_ID!==undefined?env.KTEAM_GMAIL_OAUTH_CLIENT_ID:OFFICIAL_GMAIL_OAUTH_CLIENT_ID;
 const gmailSecret=env.KTEAM_GMAIL_OAUTH_CLIENT_ID?env.KTEAM_GMAIL_OAUTH_CLIENT_SECRET||undefined:undefined;
 const gmail=MAIL_OAUTH_CREDENTIALS_SCHEMA.safeParse({clientId:gmailId,...(gmailSecret?{clientSecret:gmailSecret}:{})});
 const outlook=MAIL_OAUTH_CREDENTIALS_SCHEMA.safeParse({clientId:env.KTEAM_OUTLOOK_OAUTH_CLIENT_ID});
 const apps:MailOAuthApps={};
 if(gmail.success)apps.gmail=gmail.data;
 if(outlook.success)apps.outlook=outlook.data;
 return apps;
}
