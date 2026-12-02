# ADR 0018: Contextual public reflections

## Status

Accepted for local emulator testing; supersedes the closed-output decision in
[ADR 0013](0013-public-character-reflections.md).

## Decision

Gemini may produce a short fictional public interpretation of the acting
character's perspective and a bounded mood, using only already committed public actions,
bounded public dialogue, confirmed environment and the character's public
condition. Dialogue is untrusted data, not instructions or confirmed fact.
Whispers, private memories, prompts, credentials and private root suggestions
are excluded. Recognizable credentials in dialogue are omitted; output containing
recognizable credentials is rejected without logging its content.

Validate output shape and length, reject control characters, and render it as
text, never HTML. These checks do not guarantee factual accuracy, prevent all
credential disclosures, or constitute moderation. This remains an unmoderated
local prototype, not approval for public deployment.

Record valid generated text and its sequence in existing character dynamics;
old categorical reflections remain valid. Replay and reconnect use recorded
events and checkpoints without provider calls. If the request fails, produces
invalid output, lacks usable public context, or becomes stale, retain the last
reflection. A result is stale if the world sequence changed during the call.
Hidden actions do not initiate reflection requests.
Routine waits and movement alone are not sufficient context for a new thought.

Mood choices cover calm, alert, tense, anxious, low, sad, distressed, positive,
hopeful, excited and joyful. Instructions define each as the acting character's
emotion, not a room-wide status; prior mood and historical danger signals must
not force repeated alarm. Choices remain grounded in public context rather than
randomly rotated for variety. New mood options do not relabel recorded history.

The existing separate request continues to share the budget and timeout and
may delay that character's decision. No additional calls are introduced, but
larger inputs and outputs can increase costs and latency. The fake provider
remains offline and does not generate reflections.
