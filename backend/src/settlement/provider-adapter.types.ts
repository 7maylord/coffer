export const providerAdapterErrorCodes = [
  'PROVIDER_DISABLED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_RESPONSE_INVALID',
  'PROVIDER_SIGNATURE_INVALID',
  'UNSUPPORTED_PROVIDER_ASSET',
  'LIVE_OPERATION_DISABLED',
] as const;

export type ProviderAdapterErrorCode =
  (typeof providerAdapterErrorCodes)[number];

export class ProviderAdapterError extends Error {
  constructor(
    readonly code: ProviderAdapterErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderAdapterError';
  }
}
