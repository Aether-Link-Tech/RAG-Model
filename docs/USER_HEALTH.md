# Admin user health dashboard (FR-076)

The admin **User health** page (`/admin/users`) shows every account with its status,
document count, storage and last activity, so an admin can spot quarantined or
unusual accounts and act on them (wipe, un-quarantine).

## API: `GET /api/v1/admin/users/health` (AL-272)

Admin only. Non-admins get `403`, signed-out callers `401`.

| Query | Default | Allowed |
| --- | --- | --- |
| `limit` | 50 | 1 to 200 |
| `offset` | 0 | 0 or more |

Response, newest accounts first, deleted accounts left out:

```json
{
  "items": [
    {
      "id": "…",
      "email": "user@example.com",
      "full_name": "User Name",
      "role": "user",
      "status": "active",
      "quarantined": false,
      "document_count": 3,
      "storage_bytes": 3500,
      "storage_limit_bytes": 1073741824,
      "storage_limit_is_default": true,
      "last_activity": "2026-12-09T10:15:00Z"
    }
  ],
  "total": 42,
  "limit": 50,
  "offset": 0
}
```

- `document_count` and `storage_bytes` include the user's **private** documents.
  Admins cannot read those documents (RLS hides them), so the numbers come from the
  `admin_user_health_stats(uuid[])` database function. It runs as its owner, returns
  only numbers per user, and refuses any session that is not bound to an admin.
- `storage_limit_bytes` is the limit that applies to the user (0 = no limit) and `storage_limit_is_default`
  says whether it is the default (`MAX_USER_STORAGE_BYTES`) or one an admin set with
  `PUT /api/v1/admin/users/{id}/storage-limit` (FR-085 / AL-351).
- `last_activity` is the newest document or conversation activity, or `null` if the
  user has done neither.

## Manual UI test checklist (AL-275)

Run the stack with `docker compose up -d --build`, then sign in as an admin.

1. Open **User health**. The table shows status, documents, storage and last activity
   for every account, with no "Showing accounts only" notice.
2. As a normal user, upload a document. Refresh the admin page: that user's document
   count and storage go up, and last activity shows "just now".
3. Quarantine that user (5 rejected uploads, or `UPDATE users SET status='quarantined'`).
   Refresh: the row is highlighted as **Quarantined** and the Quarantined card counts it.
4. Click **Un-quarantine** on that row and confirm. The row turns **Active**.
5. Click **Wipe data** on a test user and confirm. Their document count and storage drop to 0.
6. Your own row has no **Wipe data** button.
7. Search, the status and role filters, and column sorting all work.
8. Sign in as a normal user and open `/admin/users`: access is refused.
