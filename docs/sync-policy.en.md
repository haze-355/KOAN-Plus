# Data refresh strategy

[Back to README](../README.en.md) · [日本語](./sync-policy.md)

Technical reference. For everyday use, see the refresh guidance in the README.

KOAN Plus uses separate cache lifetimes for frequently changing information and
expensive synchronization tasks.

- With auto-login enabled, startup, navigation, focus, reconnection, and a local
  30-second freshness check refresh only expired data. The local check itself
  sends no university requests. Hidden and offline pages start no automatic sync.
- Manual refresh reuses the last minute of recent bulletin, current class-change,
  CLE assignment-list, and message data while preserving longer-lived caches.
  Deferred requests retry automatically while visible and online. Web Locks
  prevent duplicate dashboard, bulletin, and grade refreshes across tabs, with
  a separate lock for each target. A bulletin crawl can run alongside a
  dashboard or grade refresh once each meets its own refresh conditions.
  Tabs share completed cache writes, and resource cooldowns and leases still apply.
- Concurrent KOAN portal authentication checks share an active request. CLE
  readiness checks do the same for each tab. Completed authentication results
  are not cached.
- Each service retains the ID of its extension-owned authentication tab in
  browser session storage. Retries after a polling timeout or background restart
  reuse that tab without navigating away from an unfinished OTP form. Closed
  tabs or tabs moved to unrelated sites are replaced; successful authentication
  releases ownership. Polling deadlines and synchronization backoff are unchanged.
- KOAN checks the current login state immediately and waits up to 90 seconds
  for login. It rechecks the portal when the authentication tab reaches a
  loaded KOAN page and continues periodic checks about every five seconds.
  Closing the authentication tab ends the wait.
- Dashboard refresh fetches only the categories whose cache lifetime has expired.
  KOAN and CLE failures are tracked separately. Either service can refresh
  during the other's backoff, subject to its cache lifetime and request limits.
- KOAN refreshes reuse category caches: this week's class changes and unread
  bulletins use a short interval, survey listings and the current schedule use
  a medium interval, schedule and class-change pages up to eight weeks ahead
  use a six-hour cache, and course registration mappings are refreshed daily.
- CLE refreshes reuse cached data by category. Message summaries normally use a
  15-minute cache, assignment lists 10 minutes, and course mappings 24 hours.
  Assignment status enrichment uses status-aware intervals because it costs
  additional per-assignment requests.
- CLE assignment status enrichment prioritizes nearby unfinished assignments.
  When the student gradebook is available, the same course response supplies
  the assignment list and helps verify statuses. Each refresh checks bulk
  gradebook evidence for up to 12 courses and updates every eligible assignment
  it can verify from those results. Individual checks such as attempt history
  are limited to six assignments on normal refreshes and 12 on initial or forced
  refreshes. On first load, a second batch runs only if all six checks succeeded
  and time remains. When resuming pending checks with a cached course list and
  a known account, one membership record confirms the current user.
  These reads use GET only.
  Normal refreshes inspect assignments due between 30 days ago and 14 days
  ahead, plus assignments without a due date. Submitted work remains eligible
  outside this window so posted grades can be detected. Graded,
  submitted, and expired items are rechecked after seven days, six hours, and
  24 hours respectively. The cache is not marked complete while eligible
  assignment statuses remain unchecked.
- CLE announcements are fetched progressively for currently enrolled courses.
  The selected and recently used courses are prioritized, with up to 12 courses
  per refresh and a separate two-hour cache per course.
  Remaining courses continue on later refreshes.
- Bulletin snapshots use a six-hour cache for automatic and manual updates. The
  first run builds the snapshot; later runs stop paging per genre after two
  consecutive pages contain only previously known bulletins. Hitting a page
  limit leaves the snapshot marked partial. Resuming skips recently completed
  genres in the current cache format.
- Bulletin bodies are not prefetched because opening a detail page may change
  unread state.
- Expired cached data remains visible while refreshes run. Identical in-flight
  URL requests are shared, and repeated failures use per-target exponential
  backoff. Unexpected response shapes and incomplete pagination preserve the
  previous cache and are reported as partial refreshes instead of empty data.
- Grades refresh automatically on a six-hour cache lifetime, even without opening
  the grades page. Manual updates reuse the last minute of results. Authentication
  and fetch failures preserve saved data and use increasing retry delays.

Bulletin crawls retain page, runtime, and request-gap limits. Disabling auto-login
also stops periodic automatic synchronization; manual refresh remains available.

When a bulletin crawl hits its time limit or encounters a network or page-shape
failure, it retains bulletins already parsed and completed genres while marking
the snapshot partial. Retries can skip completed genres; unfinished genres still
start at their first page. Schedule and bulletin crawls do not request a page
that would be discarded immediately after reaching the traversal limit.

## Explicit retries

A user-initiated retry can shorten the target's scheduler wait to one minute,
but resource-specific limits still apply. It does not guarantee a university
request after one minute. Bulletin snapshot sync requires at least ten minutes
between attempts and six hours after a completed sync. An active bulletin
sync in another tab must also finish before a new bulletin sync starts.

Automatic retries wait longer after repeated failures. Both manual and automatic
retries preserve cross-tab exclusion and resource-specific waiting periods.

See [sync.ts](../src/sync.ts), [koan.ts](../src/koan.ts), and [cle.ts](../src/cle.ts).
