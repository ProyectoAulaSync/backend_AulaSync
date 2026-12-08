const SAFE_ERROR_CODE = /^(auth|app|firestore|functions)\/[a-z0-9_-]+$/;

function getSafeErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return 'unclassified';
  }

  const { code } = error;
  return typeof code === 'string' && SAFE_ERROR_CODE.test(code) ? code : 'unclassified';
}

export function logSafeError(context: string, error: unknown): void {
  console.error(`${context} (${getSafeErrorCode(error)})`);
}
