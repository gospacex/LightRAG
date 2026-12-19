# platform-users

平台用户域：成员管理（账号、角色、案件分配）与权限配置。进程级存储，与案件注册表一致的单 worker 约束。权限语义覆盖原型六个功能开关（源料管理/图谱/分析/智能检索/看板管理/设置）。

## ADDED Requirements

### Requirement: User CRUD

`GET /users` SHALL 返回成员列表（姓名、邮箱、角色、案件数、在线状态字段供前端展示）；`POST /users` SHALL 创建成员；`PUT /users/{id}` SHALL 更新成员（角色、案件分配）。成员进程级存储。

#### Scenario: Member list is served

- **WHEN** 设置页人员管理打开
- **THEN** `GET /users` 返回成员列表，含角色徽章与案件数

#### Scenario: Member case assignment via user update

- **WHEN** 通过 `PUT /users/{id}` 将"李律师"的角色改为"协办律师"并分配案件
- **THEN** `GET /users` 反映新角色与案件分配

### Requirement: Permission Configuration

`GET /permissions` SHALL 返回角色×功能开关矩阵（管理员/主办律师/协办律师 × 六项功能）；`PUT /permissions` SHALL 保存矩阵修改。角色为固定枚举（管理员、主办律师、协办律师），功能开关为固定六项。

#### Scenario: Permission matrix is editable

- **WHEN** 通过 `PUT /permissions` 将协办律师的"图谱"开关打开
- **THEN** `GET /permissions` 返回更新后的矩阵

#### Scenario: Roles are fixed enumerations

- **WHEN** 请求携带角色=外部顾问（枚举外取值）
- **THEN** 返回 400，角色枚举不开放扩展
