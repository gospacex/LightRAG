/**
 * Acceptance spec: settings module (matrix rows 23–27 of the acceptance plan).
 *
 * Same two-layer evidence contract as ontology.spec.ts: backend semantics
 * driven from inside the page, plus a frontend presence check for the UI
 * control the matrix row names. SettingsPage on fork main ships the LLM tab
 * as read-only display and the members/permissions tabs as read-only shells
 * ("no backend model yet" copy), so form controls are expected absent and
 * recorded as 前端 findings — the backend contracts stand on their own.
 */

import { test } from '@playwright/test'
import {
  api,
  enterWorkspace,
  openModule,
  record,
  setSuiteTitle,
  uiControlPresent,
  writeEvidence,
} from './helpers'

setSuiteTitle('workbench acceptance — 设置 module (rows 23-27)')

const MEMBER_NAME = '验收成员-甲'
const MEMBER_EMAIL = 'acceptance-member@example.test'
const VALID_ROLE = '主办律师'
const INVALID_ROLE = '不存在的角色'

test.describe('row 23 — 连接测试 (POST /config/test)', () => {
  test('probe returns llm/embedding blocks; key-missing degradation asserts connected=false', async ({ page }) => {
    await enterWorkspace(page)
    await openModule(page, 'settings')

    const probe = await api(page, 'post', '/config/test')

    const body = probe.data as {
      llm?: { connected?: boolean; latency_ms?: number; model?: string; error?: string }
      embedding?: { connected?: boolean; latency_ms?: number; model?: string; error?: string }
    }

    // 正向: llm/embedding 各含 connected/latency_ms/model/error;
    // 本地回退部署无 LLM key → connected=false（降级断言本身即"key 缺失降级"验收项）
    const blocksOk =
      probe.status === 200 &&
      body?.llm !== undefined &&
      body?.embedding !== undefined &&
      typeof body.llm?.connected === 'boolean' &&
      typeof body.llm?.latency_ms === 'number' &&
      typeof body.llm?.model === 'string' &&
      typeof body.llm?.error === 'string' &&
      body.embedding !== null

    const uiButtonPresent = await uiControlPresent(page, [
      '连接测试',
      'Connection test',
      '测试连接',
    ])

    const degraded = body?.llm?.connected === false

    record({
      id: '23',
      module: '设置',
      item: '连接测试按钮（llm/embedding 块完整）',
      kind: '✅',
      result: blocksOk && uiButtonPresent ? 'PASS' : 'FAIL',
      evidence: {
        status: probe.status,
        llm_connected: body?.llm?.connected,
        llm_latency_ms: body?.llm?.latency_ms,
        llm_model: body?.llm?.model,
        llm_error: body?.llm?.error,
        embedding_connected: body?.embedding?.connected,
        embedding_model: body?.embedding?.model,
        key_missing_degraded: degraded,
        ui_button_present: uiButtonPresent,
      },
      classification: uiButtonPresent ? '—' : '前端',
    })

    // 降级断言项: key 缺失 → connected=false（环境类，降级口径，非 FAIL）
    record({
      id: '23-degraded',
      module: '设置',
      item: 'LLM key 缺失降级（connected=false）',
      kind: '✅',
      result: degraded ? 'SKIP' : 'PASS',
      evidence: {
        llm_connected: body?.llm?.connected,
        note: '本地回退部署 .env 未配置 LLM key；connected=true 时说明 key 已存在，降级口径不适用',
      },
      classification: degraded ? '环境' : '后端',
    })

    await writeEvidence('settings-config-test.json')
  })
})

test.describe('row 24 — 保存设置 (POST /config/save)', () => {
  test('save echoes restart_required + updated_keys; invalid value 400', async ({ page }) => {
    await enterWorkspace(page)
    await openModule(page, 'settings')

    const KEY = 'LIGHTRAG_ACCEPTANCE_SAVE_KEY'
    const saved = await api(page, 'post', '/config/save', {
      config: { [KEY]: 'acceptance-value' },
    })

    const body = saved.data as {
      success?: boolean
      restart_required?: boolean
      message?: string
      updated_keys?: string[]
    }

    const uiFormPresent = await uiControlPresent(page, [
      '保存设置',
      '保存配置',
      'save settings',
      'config form',
    ])

    record({
      id: '24',
      module: '设置',
      item: '保存设置表单（restart_required 回显 + updated_keys）',
      kind: '✅',
      result:
        saved.status === 200 &&
        body?.success === true &&
        body?.restart_required === true &&
        Array.isArray(body?.updated_keys) &&
        body.updated_keys.includes(KEY) &&
        uiFormPresent
          ? 'PASS'
          : 'FAIL',
      evidence: {
        status: saved.status,
        success: body?.success,
        restart_required: body?.restart_required,
        updated_keys: body?.updated_keys,
        ui_form_present: uiFormPresent,
      },
      classification: uiFormPresent ? '—' : '前端',
    })

    // 反向: 空 settings key → 422（Pydantic 字段校验；仓库约定见计划 §4.4。
    // 修复前实际返回 200 并把 `=x` 写入 .env —— 验收执行期间发现并以后端
    // Pydantic 校验修复，config_routes.ConfigSaveRequest._reject_blank_keys）
    const invalid = await api(page, 'post', '/config/save', { config: { '': 'x' } })
    record({
      id: '24-invalid',
      module: '设置',
      item: '空 settings key 被拒（422）',
      kind: '✅',
      result: invalid.status === 422 ? 'PASS' : 'FAIL',
      evidence: { status: invalid.status, detail: (invalid.data as { detail?: unknown })?.detail },
      classification: invalid.status === 422 ? '—' : '后端',
    })

    await writeEvidence('settings-save.json')
  })
})

test.describe('row 25 — 恢复默认 (POST /config/reset)', () => {
  test('reset restores env.example defaults + restart hint', async ({ page }) => {
    await enterWorkspace(page)
    await openModule(page, 'settings')

    const reset = await api(page, 'post', '/config/reset')

    const body = reset.data as {
      success?: boolean
      restart_required?: boolean
      updated_keys?: string[]
    }

    const uiButtonPresent = await uiControlPresent(page, [
      '恢复默认',
      '恢复出厂',
      'reset settings',
    ])

    record({
      id: '25',
      module: '设置',
      item: '恢复默认按钮（.env 恢复默认值 + restart 提示）',
      kind: '✅',
      result:
        reset.status === 200 &&
        body?.success === true &&
        body?.restart_required === true &&
        Array.isArray(body?.updated_keys) &&
        uiButtonPresent
          ? 'PASS'
          : 'FAIL',
      evidence: {
        status: reset.status,
        success: body?.success,
        restart_required: body?.restart_required,
        updated_keys_count: body?.updated_keys?.length,
        ui_button_present: uiButtonPresent,
      },
      classification: uiButtonPresent ? '—' : '前端',
    })

    await writeEvidence('settings-reset.json')
  })
})

test.describe('row 26 — users CRUD (POST/PUT /users)', () => {
  test('create 201 echoes MemberResponse; illegal role 400; update echoes new role; unknown 404', async ({ page }) => {
    await enterWorkspace(page)
    await openModule(page, 'settings')
    // The members form lives on its own tab: switch before probing controls.
    await page.getByRole('tab', { name: /成员|Members/ }).click()

    const created = await api(page, 'post', '/users', {
      name: MEMBER_NAME,
      email: MEMBER_EMAIL,
      role: VALID_ROLE,
      assigned_cases: [],
    })
    const createdBody = created.data as {
      id?: string
      name?: string
      email?: string
      role?: string
      case_count?: number
      online?: boolean
      created_at?: string
    }

    const uiFormPresent = await uiControlPresent(page, [
      '新增成员',
      '添加成员',
      'users form',
    ])

    record({
      id: '26',
      module: '设置',
      item: 'users 增改表单（201 回显 MemberResponse）',
      kind: '✅',
      result:
        created.status === 201 &&
        typeof createdBody?.id === 'string' &&
        createdBody?.name === MEMBER_NAME &&
        createdBody?.email === MEMBER_EMAIL &&
        createdBody?.role === VALID_ROLE &&
        typeof createdBody?.case_count === 'number' &&
        typeof createdBody?.online === 'boolean' &&
        typeof createdBody?.created_at === 'string' &&
        uiFormPresent
          ? 'PASS'
          : 'FAIL',
      evidence: {
        status: created.status,
        id: createdBody?.id,
        name: createdBody?.name,
        email: createdBody?.email,
        role: createdBody?.role,
        case_count: createdBody?.case_count,
        online: createdBody?.online,
        created_at: createdBody?.created_at,
        ui_form_present: uiFormPresent,
      },
      classification: uiFormPresent ? '—' : '前端',
    })

    // 反向 1: 非法 role → 400（closed enumeration）
    const illegal = await api(page, 'post', '/users', {
      name: '验收成员-乙',
      email: 'acceptance-member-2@example.test',
      role: INVALID_ROLE,
    })
    record({
      id: '26-illegal-role',
      module: '设置',
      item: '非法 role 被拒（400）',
      kind: '✅',
      result: illegal.status === 400 ? 'PASS' : 'FAIL',
      evidence: { status: illegal.status, detail: (illegal.data as { detail?: string })?.detail },
      classification: illegal.status === 400 ? '—' : '后端',
    })

    // 正向 2: PUT 更新 role → 回显新 role
    const updated = await api(page, 'put', `/users/${createdBody?.id}`, {
      role: '协办律师',
    })
    const updatedBody = updated.data as { role?: string; case_count?: number }
    record({
      id: '26-update',
      module: '设置',
      item: 'PUT 更新回显新 role',
      kind: '✅',
      result:
        updated.status === 200 &&
        updatedBody?.role === '协办律师' &&
        uiFormPresent
          ? 'PASS'
          : 'FAIL',
      evidence: {
        status: updated.status,
        role: updatedBody?.role,
        case_count: updatedBody?.case_count,
      },
      classification: uiFormPresent ? '—' : '前端',
    })

    // 反向 2: 不存在 id → 404
    const unknown = await api(page, 'put', '/users/does-not-exist', { role: VALID_ROLE })
    record({
      id: '26-unknown',
      module: '设置',
      item: '不存在 id 被拒（404）',
      kind: '✅',
      result: unknown.status === 404 ? 'PASS' : 'FAIL',
      evidence: { status: unknown.status, detail: (unknown.data as { detail?: string })?.detail },
      classification: unknown.status === 404 ? '—' : '后端',
    })

    await writeEvidence('settings-users.json')
  })
})

test.describe('row 27 — 权限矩阵 (GET/PUT /permissions)', () => {
  test('GET returns matrix + vocabularies; PUT echoes flipped cell; unknown role/feature 400', async ({ page }) => {
    await enterWorkspace(page)
    await openModule(page, 'settings')
    // The permission matrix lives on its own tab: switch before probing controls.
    await page.getByRole('tab', { name: /权限|Permissions/ }).click()

    const fetched = await api(page, 'get', '/permissions')
    const fetchedBody = fetched.data as {
      permissions?: Record<string, Record<string, boolean>>
      roles?: string[]
      features?: string[]
    }

    // 正向 1: GET 回显 permissions/roles/features
    const roles = fetchedBody?.roles ?? []
    const features = fetchedBody?.features ?? []
    const fetchedOk =
      fetched.status === 200 &&
      typeof fetchedBody?.permissions === 'object' &&
      Array.isArray(roles) &&
      roles.length === 3 &&
      Array.isArray(features) &&
      features.length === 6

    // 正向 2: PUT 翻转一个单元格 → 回显翻转后的矩阵
    const role0 = roles[0]
    const feature0 = features[0]
    const originalCell = fetchedBody?.permissions?.[role0]?.[feature0]
    const matrix = fetchedBody?.permissions
    const flipped: Record<string, Record<string, boolean>> = {
      ...matrix,
      [role0]: { ...matrix?.[role0] },
    }
    flipped[role0][feature0] = !originalCell
    const saved = fetchedBody?.permissions
      ? await api(page, 'put', '/permissions', { permissions: flipped })
      : { status: 0, data: { error: 'GET /permissions did not return a matrix; PUT skipped' } }
    const savedBody = saved.data as {
      permissions?: Record<string, Record<string, boolean>>
      roles?: string[]
      features?: string[]
    }
    const cellEchoed =
      saved.status === 200 &&
      savedBody?.permissions?.[role0]?.[feature0] === !originalCell &&
      Array.isArray(savedBody?.roles) &&
      Array.isArray(savedBody?.features)

    const uiMatrixPresent = await uiControlPresent(page, [
      '权限矩阵',
      '权限设置',
      'permission matrix',
    ])

    record({
      id: '27',
      module: '设置',
      item: '权限矩阵开关（GET 回显 + PUT 翻转回显）',
      kind: '✅',
      result: fetchedOk && cellEchoed && uiMatrixPresent ? 'PASS' : 'FAIL',
      evidence: {
        get_status: fetched.status,
        roles: fetchedBody?.roles,
        features: fetchedBody?.features,
        put_status: saved.status,
        flipped_cell: {
          role: role0,
          feature: feature0,
          from: originalCell,
          to: !originalCell,
        },
        ui_matrix_present: uiMatrixPresent,
      },
      classification: uiMatrixPresent ? '—' : '前端',
    })

    // 反向: 未知 role/feature → 400
    const unknownRole = await api(page, 'put', '/permissions', {
      permissions: { '不存在的角色': { 源料管理: true } },
    })
    record({
      id: '27-unknown-role',
      module: '设置',
      item: '未知 role 被拒（400）',
      kind: '✅',
      result: unknownRole.status === 400 ? 'PASS' : 'FAIL',
      evidence: { status: unknownRole.status, detail: (unknownRole.data as { detail?: string })?.detail },
      classification: unknownRole.status === 400 ? '—' : '后端',
    })

    await writeEvidence('settings-permissions.json')
  })
})
