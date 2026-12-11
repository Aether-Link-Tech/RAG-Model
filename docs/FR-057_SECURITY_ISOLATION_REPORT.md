# FR-057 / AL-85 Security and Isolation Test Coverage

The TC-ISO catalog maps the focused isolation suite to the following security boundaries:

| Case | Coverage |
| --- | --- |
| TC-ISO-01 | Private document reads are owner-only through the API and PostgreSQL RLS. |
| TC-ISO-02 | Cross-user document update, delete, insert, and download attempts are denied; private document update and direct access use 404 where applicable. |
| TC-ISO-03 | Conversation lists and histories are owner-only; foreign, unauthenticated, and admin API access is denied. |
| TC-ISO-04 | Messages and stored citations cannot cross user boundaries. |
| TC-ISO-05 | Foreign, stale, and metadata-inconsistent chunks are rejected before retrieval results are returned. |
| TC-ISO-06 | File downloads cannot cross owner storage paths; public files remain uploader-only; traversal and unsafe stored paths are rejected. |
| TC-ISO-07 | Private Chroma collections are owner-scoped; workers cannot index another user's documents. |
| TC-ISO-08 | Semantic and keyword search, and generated answers, do not expose another user's private content or internal owner IDs. |
| TC-ISO-09 | Collections and role assignments are protected from cross-user access and writes. |
| TC-ISO-10 | RLS is enforced across database tables and integrity checks detect DB/vector/file ownership inconsistencies. |

Direct access to another user's resource returns 404 where the endpoint uses
existence-hiding semantics, including document downloads. Search and answer endpoints retain
their normal response status while returning no foreign private content.

## CI

The backend workflow runs:

```text
python -m pytest tests -m isolation -v
```

before the full test suite. On pull requests targeting `develop` or `main`, PostgreSQL is
provisioned, `CI=true` makes required-database failures fatal, and a failing isolation test fails
the job. These are the project's configured PR target branches.

## Limitations

- Database RLS cases require PostgreSQL with migrations applied. Local runs may skip
  database-dependent cases when PostgreSQL is unavailable; that is not a passing database
  verification.
- Chroma tests use an in-memory client. They exercise application isolation behavior but do not
  replace deployment-level testing against a production Chroma service.
- File-system isolation tests use temporary directories and controlled path tampering; they do
  not cover every host filesystem or deployment configuration.
- The suite is a curated set of regression cases, not exhaustive fuzzing of every API, role,
  malformed identifier, or concurrent request interleaving.
