export function isOfficialDeepSeekEndpoint(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  const url = URL.parse(baseUrl);
  return !!url && url.origin === 'https://api.deepseek.com' && !url.username && !url.password
    && /^\/(?:v1\/?)?$/.test(url.pathname) && !url.search && !url.hash;
}
