# Retrieval authorization path (FR-025 / AL-229)

How `POST /api/v1/retrieval/query` decides which chunks a caller may see.

## Rule

A caller can read their **own** documents and **public** documents, and only once they are
`indexed`. Request fields can narrow this set but never extend it. The caller's identity
comes from the Bearer token only; no request field names a user.

## Steps

1. **Authenticate.** The token gives the user; the database session runs as `rag_app`
   with transaction-local `app.user_id`, so PostgreSQL RLS applies to every query.
2. **Validate.** Unknown filter names (for example `user_id`) are rejected with 422.
3. **Resolve filters** (`services/retrieval_filters.py`), when given: select ids of
   documents that are readable, indexed **and** match every filter. A collection must
   belong to the caller; otherwise the answer is 404, the same as for a missing one.
   No matching id means an empty result without searching.
4. **Gather candidates.** Only the public collection and the caller's own private
   collection are opened. Private reads use `private_owner_filter()`. Filter ids are
   ANDed with that access filter.

   | Mode | Candidates from |
   |---|---|
   | `semantic` | `query_authorized_chunks` (ChromaDB vector search) |
   | `keyword` | BM25 index over the same two collections (`services/keyword_search.py`) |
   | `hybrid` | both, merged by rank fusion (`services/hybrid_search.py`) |

5. **Authorize** (AL-128, `authorize_retrieved_chunks`): candidates' documents are looked
   up in PostgreSQL in one batch. A chunk is dropped when its document is missing, not
   readable, not `indexed`, or disagrees with the chunk's metadata (visibility, owner).
6. **Respond.** `user_id` is removed from metadata. Errors return a generic message.

Step 5 is the access decision. Steps 3 and 4 reduce what reaches it, so a stale keyword
index or a wrong filter cannot expose a chunk.

## Tests

- `backend/tests/test_retrieval_filters.py`: filters cannot widen access
- `backend/tests/test_chunk_access_control.py`: the authorization check itself
- `backend/tests/test_keyword_search.py`, `test_hybrid_search.py`: isolation per mode

## Other entry points

- `POST /api/v1/retrieval/keyword` does not take these filters; it searches every chunk the caller may read.
- Chat (`POST /api/v1/chat/ask`) takes the scope switches `include_private` / `include_public`. When the
  question names documents (an @mention or a filename, `query_intent.resolve_mentioned_documents`), the search
  is narrowed to those document ids; a follow-up keeps the documents of the previous turn. The ids are passed
  as `document_ids` to the same retrieval, so every chunk still goes through `query_authorized_chunks`.
