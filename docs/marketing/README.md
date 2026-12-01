<!-- docs/marketing/README.md -->

# BuildOS Marketing

Start at [START_HERE.md](START_HERE.md). It is the single map of what's live in this folder,
the positioning framings, and the synthesis docs.

Archived marketing docs keep their paths under `docs/archive/docs/marketing/`.

## Filing rules

- Campaign strategy lives with its campaign in `campaigns/<name>/`. Platform logs and person memory
  live in `social-media/`. Compositions live in `visual-assets/projects/`.
- When a campaign, log batch, or research pass is finished, move it with
  `git mv <path> docs/archive/<same path>` and fold what it taught into the matching `SYNTHESIS-*.md`.
- Commit authored docs, project manifests, composition source, and curated masters. Keep raw captures,
  media caches, snapshots, and draft renders local and ignored.
- Agents never generate images. They write the prompt and hand it to DJ.
