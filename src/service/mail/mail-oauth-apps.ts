import { MAIL_OAUTH_CREDENTIALS_SCHEMA,type MailOAuthInput } from '../shared/mail-connectors-ipc-contract.js';
import type { z } from 'zod';

type OAuthCredentials=z.infer<typeof MAIL_OAUTH_CREDENTIALS_SCHEMA>;
export type MailOAuthApps=Partial<Record<MailOAuthInput['provider'],OAuthCredentials>>;
export type ResolvedMailOAuthInput=MailOAuthInput & OAuthCredentials;

/** Read deployment settings in the host; only availability is exposed to settings. */
export function loadMailOAuthApps(env:NodeJS.ProcessEnv=process.env):MailOAuthApps {
 const gmail=MAIL_OAUTH_CREDENTIALS_SCHEMA.safeParse({clientId:env.KTEAM_GMAIL_OAUTH_CLIENT_ID,clientSecret:env.KTEAM_GMAIL_OAUTH_CLIENT_SECRET||undefined});
 const outlook=MAIL_OAUTH_CREDENTIALS_SCHEMA.safeParse({clientId:env.KTEAM_OUTLOOK_OAUTH_CLIENT_ID});
 const apps:MailOAuthApps={};
 if(gmail.success)apps.gmail=gmail.data;
 if(outlook.success)apps.outlook=outlook.data;
 return apps;
}
