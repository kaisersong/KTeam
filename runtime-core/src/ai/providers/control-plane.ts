import { isKimiCodingRuntimeModel } from './kimi-models.js';
import { getSupportedModelReasoningEfforts } from './model-reasoning-effort.js';
import type { ConfigInput } from '../../types.js';
import { normalizeConfig } from './normalize.js';
import { findCatalogModel, getProviderProfile } from './registry.js';
import type { ModelRuntimeOptions, ProtocolId } from './types.js';
import { resolveProviderTransport } from './auth-resolver.js';
import { resolveConfiguredModelBinding } from './model-binding.js';
import { isOfficialDeepSeekEndpoint } from './deepseek-vision.js';
import {
  isOfficialKimiK3OpenAIEndpoint,
  resolveModelRuntimeOptions,
} from './model-runtime-options.js';

export interface ResolvedModelBinding {
  providerId: string;
  providerType: 'first_party' | 'custom';
  modelId: string;
  wireModel: string;
  protocol: ProtocolId;
  apiKey: string;
  baseUrl?: string;
  headers: Record<string, string>;
  capabilities: string[];
  runtimeOptions?: ModelRuntimeOptions;
}

export class MissingProviderApiKeyError extends Error {
  readonly code = 'missing_provider_api_key';

  constructor(
    readonly providerId: string,
    envHint: string,
  ) {
    super(
      `未配置 API Key。首次使用请运行: kteam login\n`
      + `脚本配置: kteam config set api-key <key> --provider ${providerId}\n`
      + `或设置环境变量 KTEAM_${envHint}_API_KEY（也支持标准环境变量 ${envHint}_API_KEY）\n`
      + '如果已设置环境变量但仍报此错，可运行: kteam doctor --check-keys 验证候选 Key 是否可用',
    );
  }
}

export function resolveRuntimeModelBinding(rawConfig: ConfigInput, requestedModelId?: string, requireApiKey = true): ResolvedModelBinding {
  const config = normalizeConfig(rawConfig);
  const { modelId, providerId, modelEntry, providerConfig } = resolveConfiguredModelBinding(config, requestedModelId);
  const providerProfile = getProviderProfile(providerId);
  const transport = resolveProviderTransport(config, providerId);
  const wireModel = modelEntry.model
    || providerProfile?.defaultModel.model
    || (providerConfig.protocol === 'anthropic' ? 'claude-opus-4-6' : 'default');
  // getProviderProfile 按 id 查表，不看 providerConfig.type —— 所以一个 id 与官方
  // 撞名的 custom provider（Desktop 允许用户把自定义 provider 命名为 "GLM"）会拿到
  // 官方 profile。只有 first-party 才允许继承 catalog 元数据。
  const catalogModel = providerConfig.type === 'first_party'
    ? findCatalogModel(providerProfile, modelId, wireModel)
    : undefined;

  if (requireApiKey && !transport.apiKey && providerConfig.type !== 'custom') {
    const envHint = (providerProfile?.envPrefixes[0] ?? providerId.toUpperCase()).toUpperCase();
    throw new MissingProviderApiKeyError(providerId, envHint);
  }

  if (providerConfig.type === 'custom' && !transport.baseUrl) {
    throw new Error('custom 模型需要配置 baseUrl。请运行: kteam config set model custom --base-url <url>');
  }

  const catalogRuntimeModel = providerId === 'kimi'
    && isKimiCodingRuntimeModel(catalogModel?.model)
    && (
      providerConfig.protocol !== 'openai_legacy'
      || !isOfficialKimiK3OpenAIEndpoint(transport.baseUrl)
    )
    ? undefined
    : catalogModel;
  const acceptsConfiguredRuntimeOptions = providerId !== 'kimi' || (
    isKimiCodingRuntimeModel(wireModel)
    && providerConfig.protocol === 'openai_legacy'
    && isOfficialKimiK3OpenAIEndpoint(transport.baseUrl)
  );
  // New catalog selections copy K2.8 vision metadata as well as runtime options.
  // An effort alone is not an opt-in: master ignored saved alias options (issue195).
  const legacyCodingAlias = providerId === 'kimi' && wireModel === 'kimi-for-coding'
    && !modelEntry.capabilities?.includes('image_in');
  const configuredRuntimeOptions = acceptsConfiguredRuntimeOptions && !legacyCodingAlias
    ? modelEntry.runtimeOptions
    : undefined;
  const { runtimeOptions } = resolveModelRuntimeOptions({
    protocol: providerConfig.protocol,
    baseUrl: transport.baseUrl,
    wireModel,
    catalogOptions: legacyCodingAlias && catalogModel
      ? { contextLimit: 262_144 }
      : catalogRuntimeModel?.runtimeOptions,
    catalogConstraints: catalogRuntimeModel?.runtimeConstraints,
    configuredOptions: configuredRuntimeOptions,
    reasoningEfforts: legacyCodingAlias ? [] : getSupportedModelReasoningEfforts({ providerId, providerType: providerConfig.type, protocol: providerConfig.protocol, wireModel, baseUrl: transport.baseUrl }),
  });

  const capabilities = modelEntry.capabilities
    ?? (legacyCodingAlias && catalogModel ? ['tools', 'thinking'] : catalogModel?.capabilities)
    ?? (providerConfig.type === 'first_party' ? providerProfile?.defaultModel.capabilities ?? [] : []);
  // Older desktop imports recorded tools/thinking only. Never broaden a custom
  // gateway, an explicit empty list, or a model with other capability flags.
  const legacyFlags = modelEntry.capabilities === undefined || (Array.isArray(capabilities) && capabilities.length > 0
    && capabilities.every((flag) => flag === 'tools' || flag === 'thinking'));
  const flash = providerConfig.protocol === 'openai_legacy'
    ? wireModel === 'deepseek-v4-flash'
    : providerConfig.protocol === 'openai_responses'
      && ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(wireModel);
  const preview = providerId === 'deepseek' && providerConfig.protocol === 'openai_legacy'
    && wireModel === 'deepseek-v4.1-flash-expires-on-0910';
  const officialFlash = (preview || flash) && legacyFlags && isOfficialDeepSeekEndpoint(transport.baseUrl);

  return {
    providerId,
    providerType: providerConfig.type,
    modelId,
    wireModel,
    protocol: providerConfig.protocol,
    apiKey: transport.apiKey,
    baseUrl: transport.baseUrl,
    headers: transport.headers,
    capabilities: officialFlash && !capabilities.includes('image_in')
      ? [...capabilities, 'image_in']
      : capabilities,
    ...(runtimeOptions ? { runtimeOptions } : {}),
  };
}
