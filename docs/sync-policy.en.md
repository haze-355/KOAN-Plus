# Data refresh strategy

[Back to README](../README.en.md) · [日本語](./sync-policy.md)

Technical reference. For everyday use, see the refresh guidance in the README.

KOAN Plus uses separate cache lifetimes for frequently changing information and
expensive synchronization tasks.

- With auto-login enabled, startup, navigation, focus, reconnection, and a local
  30-second freshness check refresh only expired data. The local check itself
  sends no university requests. Hidden and offline pages start no automatic sync.
- Manual refresh always checks recent bulletins, current class changes, CLE
  assignments and messages. It reuses valid longer-lived caches and retries
  missing, stale or failed items. Web Locks and resource leases prevent
  overlapping runs across tabs for each of the dashboard, bulletins and grades.
- Concurrent KOAN portal authentication checks share an active request. CLE
  readiness checks do the same for each tab. Completed authentication results
  are not cached.
- Each service retains the ID of its extension-owned authentication tab in
  browser session storage. Retries after a polling timeout or background restart
  reuse that tab without navigating away from an unfinished OTP form. Closed
  tabs or tabs moved to unrelated sites are replaced; successful authentication
  releases ownership. Polling deadlines and synchronization backoff are unchanged.
- Even after a timeout, the extension closes its KOAN portal once sign-in
  and any pending submission are confirmed and tasks such as grade retrieval
  have finished. It keeps CLE tabs, user-opened tabs, pinned tabs and tabs
  navigating elsewhere. It closes an active portal only when returning to
  the dashboard after manual sign-in.
- KOAN checks the current login state immediately and waits up to 90 seconds
  for login. It rechecks the portal when the authentication tab reaches a
  loaded KOAN page and continues periodic checks about every five seconds.
  Closing the authentication tab ends the wait.
- Automatic dashboard refresh fetches only the categories whose cache lifetime has expired.
  KOAN and CLE failures are tracked separately. Either service can refresh
  during the other's backoff, subject to its cache lifetime and request limits.
- KOAN refreshes reuse category caches: this week's class changes and unread
  bulletins use a short interval, survey listings and the current schedule use
  a 30-minute interval, schedule and class-change pages up to eight weeks ahead
  use a six-hour cache, and course registration mappings are refreshed daily.
- CLE refreshes reuse cached data by category. Message summaries normally use a
  15-minute cache, assignment lists 10 minutes, and course mappings 24 hours.
  Assignment status enrichment uses status-aware intervals because it costs
  additional per-assignment requests.
- For courses matched to KOAN registration by academic year and timetable
  code, assignment status and release checks have no due-date cutoff. Other
  courses use a window from 30 days ago to 14 days ahead, with exceptions for
  undated and submitted assignments.
- Course gradebooks supply evidence for all eligible assignments. Individual
  requests cover every unresolved item. Automatic checks reuse graded results
  for seven days, submitted results for six hours, confirmed expired results
  for 24 hours and other statuses for 30 minutes. Manual checks revisit unknown,
  failed and ongoing items immediately, preserving fresh confirmed grades and
  expired statuses. Unreleased work waits for its release date.
- CLE checks all eligible courses, caching announcements for two hours per
  course. Messages have a 100-page safety limit with cycle and duplicate
  detection. A refresh has a 120-second deadline and at most eight concurrent
  requests. HTTP 429 or 503 stops further reads and halves the concurrency cap.
- Automatic bulletin refreshes use a six-hour cache. Manual refreshes can
  check for changes immediately. After a complete scan, two consecutive pages
  of known entries end a genre scan. A crawl stops at 100 pages per genre or
  three minutes overall. Interrupted scans preserve results and verify the
  head and saved boundary before continuing.
- Bulletin bodies are not prefetched because opening a detail page may change
  unread state.
- Expired cached data remains visible while refreshes run. Identical in-flight
  URL requests are shared, and automatic retries use per-target exponential
  backoff. Unexpected response shapes and incomplete pagination preserve the
  previous cache and are reported as partial refreshes instead of empty data.
- Grades refresh automatically on a six-hour cache lifetime, even without opening
  the grades page. Manual updates fetch grades immediately. Failures preserve
  saved grades. Disabling auto-login stops periodic automatic synchronization.

## Explicit retries

Starting or finishing a refresh imposes no fixed wait. Manual retries bypass
automatic failure backoff. All tabs honor KOAN and CLE server waits separately
for HTTP 429, 503 and `Retry-After`. The dashboard, bulletins and grades each
allow ten manual starts per rolling five minutes across tabs. After the tenth,
both manual and automatic runs wait until the oldest start leaves the window.
When both limits apply, the later deadline wins.

See [sync.ts](../src/sync.ts), [koan.ts](../src/koan.ts), and [cle.ts](../src/cle.ts).
