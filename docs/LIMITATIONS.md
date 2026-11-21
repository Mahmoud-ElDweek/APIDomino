# Limitations

An honest list of what in this proof of concept is heuristic, simplified, or missing.
Each entry says what the POC does today and what a full version would do.

## Change detection (core)

- **`fieldPath` comes from oasdiff's message text.** oasdiff v1.39.0's JSON changelog has no structured
  field-name attribute, so `fieldPath` is extracted from the English message (`--lang en` is forced) with
  three regex patterns, each covered by a test against real output. A new oasdiff message wording would
  leave `fieldPath` empty (the change is still reported, just not mapped to a field).
- **Array notation is a heuristic.** oasdiff writes nested paths as `items/items/price`; an inner `items`
  segment is read as "array items" and becomes `items[].price`. A property literally named `items` in the
  middle of a path would be misread. A full version would resolve the path against the schema.
- **No rename detection.** oasdiff reports a rename as "removed" + "added". The agent report suggests a
  rename when one field is removed and another is added on the same endpoint and location, but this is a
  presentation hint, not analysis.
- **Spec-level changes** (e.g. `api-version-changed`) have no endpoint; they get `location: "endpoint"`
  with empty `method`/`path`, because the `Location` type has no "spec" value.
