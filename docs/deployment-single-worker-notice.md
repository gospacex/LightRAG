# 单 Worker 部署约束（law-case-workbench）

律智通案件工作台（law-case-workbench）的以下组件使用**进程级存储/编排状态**，多 worker 部署下会不一致：

- **案件注册表**（`lightrag/api/case_registry.py`）：案件元数据与镜像统计存于进程内存，key=workspace 名。
- **成员与权限域**（`lightrag/api/member_routes.py`）：用户与角色×功能矩阵存于进程内存。
- **AI 图谱助手**（`lightrag/api/graph_assistant_routes.py`）：单次指令→结构化图操作的编排状态为进程级。

因此，启用案件工作台功能时**必须在单 worker 下运行**（例如 uvicorn 不设置 `WEBUI_WORKERS` 或设为 1，Gunicorn `--workers 1`）。

多 worker 下的表现：不同 worker 持有各自的注册表/成员/助手状态，看板、成员列表与图谱助手结果可能不一致。这是已知的文档性约束（非运行时检查），不影响单 worker 部署的正确性。

后续若需多 worker，需为上述组件引入共享存储（外部 KV/DB）——属独立变更，不在本变更范围。
