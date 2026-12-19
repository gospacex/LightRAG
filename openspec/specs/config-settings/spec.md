# config-settings Specification

## Purpose
TBD - created by archiving change law-case-workbench. Update Purpose after archive.
## Requirements
### Requirement: Env-Aligned Config Display

设置页 LLM/Embedding/高级配置字段 SHALL 与 `.env` 键对齐：字段清单由 `env.example` 的键驱动生成，分组（embedding、LLM、高级检索/存储）后端映射。配置展示以只读形式提供。

#### Scenario: Config fields are env-aligned

- **WHEN** 设置页 LLM 配置页签打开
- **THEN** 展示字段对应 `.env` 的 LLM_* / EMBEDDING_* 键，值与 `.env` 一致

### Requirement: Env Atomic Save

`POST /config/save` SHALL 原子写回 `.env`（临时文件 + rename，保留注释与格式）；失败时保留原文件并返回结构化错误。写回后 SHALL 返回"需重启服务后生效"。本接口 SHALL NOT 热加载任何配置。

#### Scenario: Save atomically rewrites env file

- **WHEN** 通过 `POST /config/save` 修改一组 LLM/Embedding 键值
- **THEN** `.env` 被原子更新，注释与格式保留，响应提示需重启生效

#### Scenario: Save failure preserves original file

- **WHEN** 写回过程中失败（磁盘错误等）
- **THEN** 原 `.env` 完整保留，接口返回结构化错误，不留损坏状态

#### Scenario: Save does not hot-reload

- **WHEN** 保存 Embedding 模型配置后立即查询
- **THEN** 运行时使用旧配置（热加载不在范围），UI 展示重启提示

### Requirement: Connection Test

`POST /config/test` SHALL 探测 LLM 与 Embedding 连通性，返回结构化结果（已连接/失败、延迟、模型名、向量维度）。

#### Scenario: Test reports connection status

- **WHEN** 通过 `POST /config/test` 请求连接测试
- **THEN** 返回 LLM 与 Embedding 各自的连通状态、延迟与维度信息

### Requirement: Reset to Defaults

`POST /config/reset` SHALL 将配置恢复到 `env.example` 中定义的默认值，走与 `POST /config/save` 相同的原子写回路径（临时文件 + rename、保留注释格式、失败保留原文件）。重置后 SHALL 返回"需重启服务后生效"提示，SHALL NOT 热加载任何配置。

#### Scenario: Reset restores env defaults atomically

- **WHEN** 通过 `POST /config/reset` 恢复默认
- **THEN** `.env` 被原子重置为 env.example 默认值，注释与格式保留，响应提示需重启生效

#### Scenario: Reset failure preserves original file

- **WHEN** 重置写回过程中失败
- **THEN** 原 `.env` 完整保留，接口返回结构化错误

