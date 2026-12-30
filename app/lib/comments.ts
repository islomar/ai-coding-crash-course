// Comment limits live here rather than in commentService so that client
// components can import them without pulling the database driver into the
// browser bundle.

export const MAX_COMMENT_LENGTH = 2000;
export const THREADS_PER_PAGE = 20;

/**
 * Browsers submit textarea line breaks as CRLF, which would count each one
 * twice against the limit, so normalize before measuring or storing.
 */
export function normalizeCommentBody(body: string): string {
  return body.replace(/\r\n?/g, "\n").trim();
}

/** Fixed locale and time zone, so server and browser render the same text. */
export function formatCommentDate(isoDate: string): string {
  return new Date(isoDate).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
