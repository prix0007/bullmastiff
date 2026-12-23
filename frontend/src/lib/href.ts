/**
 * p4 T2b: links built from server data (listing, portal and job-source URLs) are only rendered
 * when they are http(s). Lit escapes text but not URL schemes, so a `javascript:` or `data:` URL
 * from an extracted page must never reach an href.
 */
export const isHttpUrl = (u: string | null | undefined): u is string => /^https?:\/\//i.test(u ?? '');
