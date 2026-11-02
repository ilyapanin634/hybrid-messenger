export const pick = jest.fn();
export const types = { allFiles: '*/*' };
export const errorCodes = { OPERATION_CANCELED: 'OPERATION_CANCELED' };
export const isErrorWithCode = (error: unknown): error is { code: string } =>
  typeof error === 'object' && error !== null && 'code' in error;
