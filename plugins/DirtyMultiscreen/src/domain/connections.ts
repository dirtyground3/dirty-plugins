/** Without HTTP/2 a browser opens at most six connections to one server, and every playing video keeps one open. */
const HTTP1_CONNECTIONS = 6;
/**
 * How many screens can stream at once over the page's protocol, as Resource Timing names it ("http/1.1", "h2"). Plain
 * HTTP/1 keeps one connection free for Stash's own requests, which otherwise wait behind the videos. Null when the
 * protocol carries every request over one connection, or is not known.
 */
export function streamLimit(protocol: string | undefined): number | null {
  return /^http\/1(\.\d)?$/i.test(protocol ?? "") ? HTTP1_CONNECTIONS - 1 : null;
}
/** The help page the warning links to: why plain HTTP plays five screens, and how a reverse proxy lifts the limit. */
export const CONNECTION_HELP =
  "https://github.com/dirtyground3/dirty-plugins/blob/main/docs/multiscreen-connection-limit.md";
