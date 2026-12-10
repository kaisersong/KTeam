export function routineExecutionMode(binding: {kind: string; modelId: string} | null | undefined) {
  if (binding?.kind === 'xiaok-hosted') return 'hosted';
  if (binding?.kind === 'local-native' && binding.modelId === 'local-agent:grok') return 'public-search';
}
