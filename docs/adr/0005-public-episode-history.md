# ADR 0005: Public episode history

## Status

Accepted

## Context

The room previously mounted a current snapshot and subscribed after its cursor,
so viewers could not see events that happened before they joined. The public
event log already contains the ordered, sanitized history.

## Decision

Subscribe from sequence zero for each episode and append public events to a
visible history in sequence order. Events at or before the snapshot cursor are
history only; later events also advance the renderer. Reconnect from the last
processed history cursor, reject gaps, and reset both views on episode changes.
The WebSocket gateway reads bounded pages from the public event collection and
continues fetching while pages are full. Its existing message format is
unchanged.

History renders text from validated public events only, using text nodes rather
than HTML. Hidden actions retain their generic public representation; private
agent state and private events are never requested by the browser.

## Consequences

Late viewers can read the entire current episode while live events continue
after catch-up. Large histories require multiple database reads and browser
entries; the API does not expose a production archive or search interface.
