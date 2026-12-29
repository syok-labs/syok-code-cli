/** Files whose content is secret by their name. */
const ENV_FILE = /(^|\/)(\.env(\.[^/]*)?|[^/]+\.env|\.dev\.vars(\.[^/]*)?)$/i;
const KEY_FILE = /(^|\/)(id_(rsa|dsa|ecdsa|ed25519)(_[^/.]*)?|[^/]+\.(pem|key|p12|pfx|ppk|jks|keystore))$/i;
const LOGIN_FILE = /(^|\/)(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials)$/i;
const EXAMPLE = /(^|\/)[^/]*(example|sample|template|\.dist|\.defaults?)[^/]*$/i;
export function secretKind(path: string): "env" | "key" | "login" | null {
  const p = path.replace(/\\/g, "/"); if (EXAMPLE.test(p)) return null;
  return ENV_FILE.test(p) ? "env" : KEY_FILE.test(p) ? "key" : LOGIN_FILE.test(p) ? "login" : null;
}
export const secretPath = (path: string): boolean => secretKind(path) !== null;
