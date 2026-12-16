/* App state and the subscriptions that redraw on it. Small enough to be a plain object with a
 * listener list — the reactivity a framework would add would be spent on four fields. */

import * as likes from "./lib/likes.js";

const listeners = new Set();

export const store = {
  scope: null,
  theme: "light",

  tweets: [],          // everything loaded so far, newest first
  cursor: null,        // the Worker's continuation token, null when the window is exhausted
  loadingMore: false,
  exhausted: false,

  pending: [],         // fetched but held back, so the feed never shifts under a thumb
  newestSeen: null,

  offline: false,
  scrollPositions: {}, // route key -> a place (see lib/place.js), so Back returns to it
  heldTweet: null,     // the post open in the detail view, kept so a reload can redraw it
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emit() {
  for (const fn of listeners) fn();
}

export function set(patch) {
  Object.assign(store, patch);
  emit();
}

/* Tweets arrive from several places — the first load, a background poll, a page of scrollback —
 * and the search index can hand back a tweet twice. Merge on id and keep newest first. */
export function mergeTweets(existing, incoming) {
  const seen = new Set(existing.map(t => t.id));
  const merged = existing.concat(incoming.filter(t => !seen.has(t.id)));
  merged.sort((a, b) => (a.published_at < b.published_at ? 1 : a.published_at > b.published_at ? -1 : 0));
  return merged;
}

/* One post reaching the feed through five different reposters is five rows of the same tweet,
 * and on a list this tightly curated that happens constantly — everyone covering the team
 * reposts the same insider. Twitter shows such a post once, and so does this.
 *
 * The original always wins over a repost of it; otherwise the first repost met stands in for
 * the rest, which in a newest-first list is the newest. Deduping here rather than in the store
 * keeps `findTweet` and `threadFor` working against everything actually loaded. */
export function tweetsForScope(scope) {
  const inScope = store.tweets.filter(t => (t.scopes || []).includes(scope));
  const originals = new Set(inScope.filter(t => !t.is_retweet).map(t => t.id));
  const seen = new Set();
  return inScope.filter(t => {
    const subjectId = (t.is_retweet && t.retweeted && t.retweeted.id) || t.id;
    if (t.is_retweet && originals.has(subjectId)) return false;
    if (seen.has(subjectId)) return false;
    seen.add(subjectId);
    return true;
  });
}

/* Every post that has been drawn, by id.
 *
 * Anything on screen can be tapped, and what is on screen is wider than the feed: a profile
 * and the opponent's beat writer are fetched on their own and never enter `store.tweets`, and
 * a quoted post exists only inside the post that quoted it — possibly inside a repost of that.
 * Looking a tapped post up by searching the places it might have come from misses whichever
 * place was not thought of, and the reader gets "that post isn't loaded" for a post they are
 * looking at. So the row renderer records what it draws, and a tap is answered from that. */
const drawn = new Map();

export function noteDrawn(tweet) {
  if (tweet && tweet.id) drawn.set(tweet.id, tweet);
}

export function findTweet(id) {
  return store.tweets.find(t => t.id === id)
      || store.pending.find(t => t.id === id)
      || drawn.get(id)
      || (likes.all().find(e => e.id === id) || {}).tweet
      || embedded(id)
      || (store.heldTweet && store.heldTweet.id === id ? store.heldTweet : null)
      || null;
}

/* A quoted or retweeted post is not stored in its own right — it arrives attached to the post
 * that referenced it. This finds one that has not been drawn yet, which is what a detail view
 * opened straight from a URL needs. */
function embedded(id) {
  for (const t of store.tweets.concat(store.pending)) {
    const inside = [t.quoted, t.retweeted, t.retweeted && t.retweeted.quoted];
    const hit = inside.find(x => x && x.id === id);
    if (hit) return hit;
  }
  return null;
}

/* Every tweet stored in the same conversation, oldest first — the thread, as far as we hold it.
 * Only tweets from tracked handles are stored, and replies to other people are never ingested,
 * so a conversation here is always one author talking to themselves. */
export function threadFor(tweet) {
  if (!tweet || !tweet.conversation_id) return [];
  return store.tweets
    .filter(t => t.conversation_id === tweet.conversation_id && t.author_handle === tweet.author_handle)
    .sort((a, b) => (a.published_at < b.published_at ? -1 : 1));
}
