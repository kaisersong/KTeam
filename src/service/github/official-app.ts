// Set after the KTeam OAuth app is registered and Device Flow is enabled.
export const OFFICIAL_GITHUB_OAUTH_CLIENT_ID = '';
export const GITHUB_OAUTH_SCOPE = 'repo';

export function githubOAuthClientId(env: NodeJS.ProcessEnv = process.env): string {
  const id = (env.KTEAM_GITHUB_OAUTH_CLIENT_ID ?? OFFICIAL_GITHUB_OAUTH_CLIENT_ID).trim();
  return /^[A-Za-z0-9._-]{1,512}$/.test(id) ? id : '';
}
