# Third-party materials and license boundaries

The root Apache-2.0 license applies only to original Five People work whose
contributors have the right to license it. It does not replace the licenses
for dependencies, fonts, assets, external services or separately sourced
content. It does not include access to hosted services, cloud accounts,
credentials, user data or live operational records. Check each dependency's
published license before redistributing a build.

## Agent skills

The checked-in `.agents/skills/` directory contains material whose complete
origin and redistribution terms have not yet been audited. The
`skills-lock.json` records these upstream sources for two skills:

- `performance-optimization`: `addyosmani/agent-skills`
- `web-design-guidelines`: `vercel-labs/agent-skills`

This list is not a complete provenance or license inventory. These skill
files are excluded from the root Apache-2.0 grant; do not redistribute them
as part of a public source release until every skill's author, source and
license have been verified and the required notices are included.

## Release gate

Before publishing a release, complete a dependency and content-license
inventory, including all checked-in agent skills and any future art, fonts or
other media. Preserve upstream notices and clearly mark material that is not
under Apache-2.0.
