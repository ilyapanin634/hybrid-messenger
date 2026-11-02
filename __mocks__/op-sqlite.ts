const executeMock = jest.fn(async () => ({ rows: [], rowsAffected: 0 }));

export const open = jest.fn(() => ({
  execute: executeMock,
  transaction: jest.fn(),
}));
export const openAsync = jest.fn();
export const moveAssetsDatabase = jest.fn();
export const getDylibPath = jest.fn();
export const isSQLCipher = jest.fn();
export const isLibsql = jest.fn();
export const isTurso = jest.fn();
export const isIOSEmbedded = jest.fn();
export const OPSQLite = { open: jest.fn() };
