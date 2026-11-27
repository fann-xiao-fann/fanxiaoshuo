import { AGENT_ROLE_META, API_ERROR_CODES, type AgentRole } from '@fanxiaoshuo/shared';
import type { ResolvedModelConfig } from '@fanxiaoshuo/agents';
import { SecretCodecError } from '../crypto/secret-codec.js';
import { ApiError } from '../errors.js';
import type { ServerDependencies } from '../server-deps.js';

/**
 * 写书角色 → 可用模型配置的解析服务（Book Bible / AI 写作 / 摘要提炼共用）。
 *
 * 解析链路：`agent_role_bindings` → `llm_models` → `llm_providers` → 解密 API Key。
 * 所有失败都在建立 SSE 流之前以标准 `ApiError` 抛出，使前端能收到规范 JSON 错误。
 */

/** 解析结果：可直接传给 `ModelGateway` 的模型配置 + 角色默认采样参数。 */
export interface ResolvedRoleModel {
  readonly config: ResolvedModelConfig;
  /** 角色绑定的默认采样温度 */
  readonly temperature: number;
  /** 角色绑定的输出 Token 上限（未配置为 null） */
  readonly maxTokens: number | null;
}

function roleLabel(role: AgentRole): string {
  return AGENT_ROLE_META[role].label;
}

/**
 * 解析指定角色的模型配置。
 *
 * @throws {ApiError} `409 AGENT_ROLE_UNBOUND` 角色未绑定 /
 *   `404 MODEL_NOT_FOUND` 模型已删除 /
 *   `409 PROVIDER_DISABLED` / `409 MODEL_DISABLED` 启停校验失败 /
 *   `500 ENCRYPTION_KEY_INVALID` 密钥解密失败
 */
export async function resolveRoleModel(
  deps: ServerDependencies,
  role: AgentRole,
): Promise<ResolvedRoleModel> {
  const bindings = await deps.agentRoles.list();
  const binding = bindings.find((item) => item.role === role);

  if (!binding) {
    throw new ApiError(
      API_ERROR_CODES.AGENT_ROLE_UNBOUND,
      `写书角色「${roleLabel(role)}」尚未绑定可用模型，请前往「模型配置」为该角色绑定模型后重试。`,
    );
  }

  const related = await deps.models.findWithProvider(binding.modelId);
  if (!related) {
    throw new ApiError(
      API_ERROR_CODES.MODEL_NOT_FOUND,
      `角色「${roleLabel(role)}」绑定的模型不存在或已被删除，请前往「模型配置」重新绑定。`,
    );
  }

  const { model, provider } = related;

  if (!provider.isEnabled) {
    throw new ApiError(
      API_ERROR_CODES.PROVIDER_DISABLED,
      `角色「${roleLabel(role)}」绑定的供应商「${provider.name}」已停用，请先在「模型配置」中启用。`,
    );
  }
  if (!model.isEnabled) {
    throw new ApiError(
      API_ERROR_CODES.MODEL_DISABLED,
      `角色「${roleLabel(role)}」绑定的模型「${model.displayName}」已停用，请先在「模型配置」中启用。`,
    );
  }

  let apiKey: string;
  try {
    apiKey = deps.codec.decrypt(provider.apiKeyEncrypted);
  } catch (error) {
    if (error instanceof SecretCodecError) {
      throw new ApiError(
        API_ERROR_CODES.ENCRYPTION_KEY_INVALID,
        '供应商 API Key 解密失败：APP_ENCRYPTION_KEY 可能已变更，请重新保存该供应商密钥。',
        { cause: error },
      );
    }
    throw error;
  }

  const config: ResolvedModelConfig = {
    providerId: provider.id,
    providerName: provider.name,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    apiKey,
    modelId: model.modelId,
    displayName: model.displayName,
    inputPricePer1m: model.inputPricePer1m,
    outputPricePer1m: model.outputPricePer1m,
  };

  return {
    config,
    temperature: binding.temperature,
    maxTokens: binding.maxTokens,
  };
}

/* -------------------------------------------------------------------------- */
/*              Change 8：语义向量模型（Embedding）解析服务              */
/* -------------------------------------------------------------------------- */

/** 解析后的语义向量模型：可直接传给 `ModelGateway.embedText` / `embedMany`。 */
export interface ResolvedEmbeddingModel {
  readonly config: ResolvedModelConfig;
  /** 模型记录（语义召回仅用其 `displayName` / 启停状态） */
  readonly modelId: string;
  /** `provider/modelId` 快照（与 `llm_usage_logs.model_ref` 同口径） */
  readonly modelRef: string;
}

/** 解密 Provider 密钥（失败统一归入 `500 ENCRYPTION_KEY_INVALID`，绝不泄露明文）。 */
function decryptProviderKey(deps: ServerDependencies, encrypted: string): string {
  try {
    return deps.codec.decrypt(encrypted);
  } catch (error) {
    if (error instanceof SecretCodecError) {
      throw new ApiError(
        API_ERROR_CODES.ENCRYPTION_KEY_INVALID,
        '供应商 API Key 解密失败：APP_ENCRYPTION_KEY 可能已变更，请重新保存该供应商密钥。',
        { cause: error },
      );
    }
    throw error;
  }
}

/**
 * 解析默认（或显式指定的）语义向量模型。
 *
 * - 显式传 `modelId`：必须存在且 `modelKind === 'embedding'`、Provider 与模型均启用；
 * - 未传：取 `models.findEnabledEmbeddingModels()` 首条（`updatedAt DESC`）；
 * - 没有任何可用向量模型时返回 `null`（调用方决定是否强制要求存在）。
 *
 * @throws {ApiError} `404 MODEL_NOT_FOUND` / `400 VALIDATION_ERROR`（非向量模型）/
 *   `409 PROVIDER_DISABLED` / `409 MODEL_DISABLED` / `500 ENCRYPTION_KEY_INVALID`
 */
export async function resolveDefaultEmbeddingModel(
  deps: ServerDependencies,
  explicitModelId?: string,
): Promise<ResolvedEmbeddingModel | null> {
  if (explicitModelId !== undefined && explicitModelId.length > 0) {
    const found = await deps.models.findWithProvider(explicitModelId);
    if (!found) {
      throw new ApiError(API_ERROR_CODES.MODEL_NOT_FOUND, '指定的语义向量模型不存在或已被删除。');
    }
    const { model, provider } = found;
    if (model.modelKind !== 'embedding') {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_ERROR,
        `模型「${model.displayName}」不是语义向量模型，请选择 modelKind 为 embedding 的模型。`,
      );
    }
    if (!provider.isEnabled) {
      throw new ApiError(
        API_ERROR_CODES.PROVIDER_DISABLED,
        `语义向量模型所属供应商「${provider.name}」已停用，请先启用供应商。`,
      );
    }
    if (!model.isEnabled) {
      throw new ApiError(
        API_ERROR_CODES.MODEL_DISABLED,
        `语义向量模型「${model.displayName}」已停用，请先启用模型。`,
      );
    }

    return {
      config: {
        providerId: provider.id,
        providerName: provider.name,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        apiKey: decryptProviderKey(deps, provider.apiKeyEncrypted),
        modelId: model.modelId,
        displayName: model.displayName,
        inputPricePer1m: model.inputPricePer1m,
        outputPricePer1m: model.outputPricePer1m,
      },
      modelId: model.id,
      modelRef: `${provider.name}/${model.modelId}`,
    };
  }

  const candidates = await deps.models.findEnabledEmbeddingModels();
  const first = candidates[0];
  if (!first) {
    return null;
  }

  return {
    config: {
      providerId: first.provider.id,
      providerName: first.provider.name,
      protocol: first.provider.protocol,
      baseUrl: first.provider.baseUrl,
      apiKey: decryptProviderKey(deps, first.provider.apiKeyEncrypted),
      modelId: first.model.modelId,
      displayName: first.model.displayName,
      inputPricePer1m: first.model.inputPricePer1m,
      outputPricePer1m: first.model.outputPricePer1m,
    },
    modelId: first.model.id,
    modelRef: `${first.provider.name}/${first.model.modelId}`,
  };
}

/**
 * 强制要求存在可用语义向量模型（索引重建 / 显式指定模型场景）。
 *
 * @throws {ApiError} `409 EMBEDDING_MODEL_NOT_CONFIGURED` 未配置任何启用中的向量模型
 */
export async function requireDefaultEmbeddingModel(
  deps: ServerDependencies,
  explicitModelId?: string,
): Promise<ResolvedEmbeddingModel> {
  const resolved = await resolveDefaultEmbeddingModel(deps, explicitModelId);
  if (!resolved) {
    throw new ApiError(
      API_ERROR_CODES.EMBEDDING_MODEL_NOT_CONFIGURED,
      '尚未配置启用中的语义向量（embedding）模型，请先在「模型配置」中添加并启用一个向量模型。',
    );
  }
  return resolved;
}
