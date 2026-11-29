/**
 * Library listings are reused until the document microversion changes.
 * One current-microversion read decides whether the cached feature trees
 * are still the document.
 */

export function cacheIsFresh(cached, microversion) {
  if (!cached || !microversion) return false;
  if (!cached.payload) return false;
  return cached.microversion === microversion;
}

export function thumbnailIsFresh(cached, microversion) {
  if (!cached?.content_base64 || !microversion) return false;
  return cached.microversion === microversion;
}
