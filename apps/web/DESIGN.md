# Five People web viewer design

The live room is a spectator experience first: introduce the premise, show the
shared room and its public history, then invite visitors to discover the cast
and participate. The room remains the authoritative story's presentation,
not a control surface.

## Live room

The live page uses an editorial visual language: warm paper, dark ink, a lilac
story feed and a lime participation accent. The scene itself stays dark, like a
screen within the page. Space Grotesk carries headings and controls; IBM Plex
Mono is used for labels and event data. Fonts remain self-hosted.

The masthead offers direct navigation. The live room introduces the show as
five AI characters in one shared room. Suggestions, wallet access, the queue
shortcut and live statistics sit above the public feed in a participation rail
beside the scene. On narrow screens the scene comes first, followed by the
participation rail and public feed; the navigation can scroll horizontally.
The invitation explains that characters decide how to respond, and the composer
offers examples without promising an outcome. Wallet packs remain populated
only from the server configuration. A Share the room control uses the native share sheet when available,
otherwise copies the public room link and exposes it for manual copying on failure.
The queue and share shortcuts share a row when space permits, leaving more
room for the public history.
Story elapsed shows wall-clock time since the current episode
began, including pauses. The introduction follows the scene layout. The public
suggestion queue follows, with a pending count, an emphasized next suggestion
and explicit queue positions separate from suggestion IDs. History shows
concise UTC times, retains full timestamps on each event and follows new
events when the viewer is at the end; a floating control returns to live after
scrolling back. Where supported, the full-screen control expands the live
page while keeping the feed and participation available; Escape exits it.
On wide screens, Expand room gives the scene the full width and moves history
below it without interrupting the feed.
The participation area links directly
to the queue with its current count; unavailable is never shown as
an empty queue. Recent suggestion responses remain available in a disclosure.
Suggestions and wallet management use independent native drawers. The
suggestion CTA focuses the eligible text input; Add credits opens only the
wallet's balance, offers and transaction history. A low-balance spectator can
also switch to the wallet from an emphasized, contextual action without losing
their text, provided top-ups are available. The wallet offers a return to the
suggestion composer. Selecting
an available character inserts their current name at the suggestion cursor.
Names update with the current public cast and are unavailable when the room
cannot be loaded. Selecting
an offer navigates directly to Stripe Checkout in the same tab; no second
Checkout link or popup is required. An unsent draft survives that round trip.
Cost and balance-adjustment messages remain beside submission. Each drawer's
close control remains visible while scrolling, and only one drawer is open at
a time. Checkout returns open the wallet, not the suggestion composer.
The paid submit button is a full-width lime action in the suggestion drawer.
After queue confirmation, the drawer closes and a live status message confirms
the result without interrupting the story.
The episode bar links to replay, while scene context,
cast and account controls follow the show. Cast cards lead to
public character details. The account's initial-setup disclosure groups the private story
premise and initial cast into a compact overview and individually expandable
character records. Restart copy explains the fate of unfinished suggestions
and reserved or spent credits before confirmation.
The live room and replay show the episode's initial plot beside the stage.
The account's initial-setup control lets an administrator review, edit and
publish a separate public synopsis; unreviewed episodes say so explicitly.
The same control lets an administrator review, edit and publish each
character's public role, traits and history. The cast detail panel updates
after publication and keeps unpublished and private material out of view.
Guests see the eligible-account credit offer beside the suggestion action, in
the suggestion drawer and next to account registration. The toolbar offer links
directly to registration and disappears after sign-in. The drawer separates
create-account and sign-in actions, and hides both while authentication is
unresolved or the viewer is signed in. The account form has explicit registration
and sign-in modes, with matching password autofill and submit actions, including Enter.
After successful authentication from either entry point, the viewer returns to
the suggestion composer.

Connection and simulation statuses must reflect their real state; loading,
empty and error messages remain visible. A skip link, focus indicators,
keyboard-scrollable history, keyboard-accessible cast cards and native dialog
preserve access without a pointer. Existing motion respects reduced-motion
preferences. No model calls or world-state changes occur in rendering.

The dark-theme toggle follows the system preference until a visitor chooses a
theme, then remembers that choice locally across the live room and replay.
Both themes retain the same hierarchy, status semantics and accessible contrast.
Character recaps and speech use compact, translucent panels; longer content
remains scrollable without covering as much of the room. The full dialogue
also remains in the subtitle below the scene.

## About page

The About page opens with an oversized editorial headline beside an original,
pixel-art-inspired illustration of the shared room. The scene uses simple
runtime-independent SVG shapes rather than borrowed game assets; its single
ambient lamp pulse stops for reduced-motion preferences. The explanation below
uses open editorial sections rather than nested cards, while retaining the
show's autonomy, moderation, replay, payment and privacy disclosures.

## Replay and scene

Replay shares the live and About masthead, paper-and-ink palette, typography
and theme toggle. Its scene remains the visual focus; play, event seeking and
speed sit together in a lilac control rail, with the selected public event
clearly readable below. Playback consumes recorded public events only and
follows the viewer's theme. The Phaser scene uses original runtime-drawn pixel
art, labelled characters and speaker-labelled subtitles. Character recaps and
details contain public information only.
Restarted rooms use theme-specific pixel-art floors, frames and furniture
arrangements from the authoritative initial snapshot.
