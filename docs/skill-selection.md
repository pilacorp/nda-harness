# Local specialist selection

NDA Harness selects optional specialist skills locally. There is no Jev server,
OpenRouter request, personal selection credential, cache, or setup command.

Before loading any specialist body, the coding agent reads only
`skills/catalog.json`. It evaluates every catalog `question` against the agreed
assignment and produces a complete Boolean choice map. It must not invent
optional deliverables merely to select a skill, and a mention of a subject,
technology, language, or background artifact is insufficient by itself.

The current specialists are `diagram-design`, `ui-ux-pro-max`,
`vietnamese-official-wording`, and `vietnamese-tech-writing`. Zero selections are
valid. More than one is valid only when the assignment genuinely includes each
deliverable. When intent is ambiguous, the agent asks the user before finalizing
the Boolean choices.

The packaged helper provides two deterministic operations:

- `select-specialists` validates the unchanged task, complete Boolean choices,
  catalog schema, IDs, entrypoint paths, and catalog revision. It returns only
  selected IDs and verified entrypoints.
- `load-specialists` repeats those checks and returns only selected bodies.

Both operations read JSON containing `task` and `choices`. Every catalog skill
ID must appear in `choices` with a Boolean value. Selection never grants
implementation or workflow approval. Record the catalog revision, selected IDs,
reasons, and any user clarification in the local task record. A child receives
only the selected ID/path/revision and does not repeat selection.
