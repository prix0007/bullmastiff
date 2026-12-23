# GET /api/library: query parameters

Unknown parameters are refused with a 400. Every error has the shape in `error-bad-filter.json`.

| Param | Type | Default | Rule | 400 `field` |
|---|---|---|---|---|
| `kind` | comma list | all | each value is one of `cover_letter`, `answers`, `interview_prep`, `recommendation_letter`, `outreach_email` | `kind` |
| `status` | comma list | all | each value is one of `draft`, `in_review`, `approved`, `sent`, `failed` | `status` |
| `mission_id` | string | none | an application id: `[a-z0-9-]`, 1-128 characters (`valid_id`) | `mission_id` |
| `job` | string | none | at most 120 characters; an exact match on the derived job, ignoring case | `job` |
| `q` | string | none | trimmed, at most 200 characters, and ignored when empty. A case-insensitive substring of the title, job, company, counterpart, subject or text. `%`, `_` and `\` match literally. | `q` |
| `sort` | enum | `updated_desc` | `updated_desc`, `updated_asc`, `title`, `job` | `sort` |
| `limit` | int | 50 | 1-200 | `limit` |
| `offset` | int | 0 | 0 or more | `offset` |

Ties are broken by `kind` ascending, then `id` ascending.

With `sort=job`, the order is: job ascending ignoring case, then null jobs, then `updated_ms` descending within a job.

Examples:
- `/api/library`
- `/api/library?kind=cover_letter,answers&status=approved&mission_id=app-1733500000000-1`
- `/api/library?q=react&sort=job&limit=50&offset=50`
