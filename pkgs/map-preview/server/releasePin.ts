// No Node imports: the Worker (worker/index.ts) bundles this too.

/**
 * A published GitHub release asset the site serves same-origin
 * (release.json). GitHub's download URLs send no CORS headers, so the browser
 * cannot read them directly, and the file is over the Workers static-asset
 * limit (25 MiB), so the Worker (worker/index.ts) proxies it by Range.
 */
export type ReleasePin = {
  /** owner/name on GitHub. */
  repo: string;
  tag: string;
  asset: string;
  bytes: number;
  sha256: string;
};

export function releaseUrl(pin: ReleasePin): string {
  return `https://github.com/${pin.repo}/releases/download/${encodeURIComponent(pin.tag)}/${encodeURIComponent(pin.asset)}`;
}

/** Layer id of the pinned asset (`release/<tag>/<asset>`), served under the same layer paths as data/. */
export function releaseLayerId(pin: ReleasePin): string {
  return `release/${pin.tag}/${pin.asset}`;
}
