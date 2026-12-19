# Single-Worker Deployment Notice (law-case-workbench)

The law-case-workbench feature set keeps two stores **in process memory**:

- **Case registry** — `lightrag/api/case_registry.py`. One in-memory dict
  (guarded by one `asyncio.Lock`) mapping a case's workspace name to its
  metadata and mirror statistics.
- **Member store** — the in-process dict inside `lightrag/api/member_routes.py`
  (`MemberStore`): members plus the role × feature permission matrix.

Both are **process-level storage**: they live in one worker's memory and are
never written to any shared backend (KV storage, database, file). This is a
deliberate deployment constraint, documented here, not a runtime check.

## Why single worker is required

Under a multi-worker deployment (e.g. `lightrag-gunicorn --workers 4`) every
worker process holds **its own copy** of both stores:

- A case created through worker A is invisible to workers B, C, D — the kanban
  board would show a per-worker slice of the real case list, and case routes
  would 404 for the workers that did not see the creation.
- Member and permission edits made on one worker are lost for the others: a
  lawyer's role change can silently not apply to half the requests.
- There is no cross-worker replication, so the copies never converge. Restarts
  also start from the seeded empty state (one 管理员 member, no cases).

## How to run single worker

Any of the standard single-worker launches is fine:

```bash
# Plain uvicorn (one process)
lightrag-server

# Gunicorn with the default worker count (1)
lightrag-gunicorn
```

If you use gunicorn explicitly, keep `--workers 1`:

```bash
lightrag-gunicorn --workers 1
```

Do **not** raise the worker count for the law-case-workbench deployment. The
LightRAG pipeline itself scales through `MAX_PARALLEL_INSERT` and the storage
backends, not through HTTP workers, so a single worker does not limit
ingestion throughput.

## What this notice does not change

- Storage backends (KV / vector / graph / doc-status) are unaffected: they are
  shared by configuration and work with any worker count.
- Document processing, queries, and the rest of the API behave normally under
  this constraint; only the case registry and member store are process-local.
- This is a deployment constraint, not a runtime check: the server starts
  happily with multiple workers, so the operator owns the `--workers 1`
  requirement.
