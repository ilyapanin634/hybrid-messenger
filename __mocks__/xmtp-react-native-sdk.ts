// Minimal stand-in for the XMTP native SDK, which Jest cannot load. Tests
// that exercise XMTP replace it with their own jest.mock().
export const Client = { create: jest.fn() };

export class PublicIdentity {
  identifier: string;
  kind: string;
  constructor(identifier: string, kind: string) {
    this.identifier = identifier.toLowerCase();
    this.kind = kind;
  }
}

export const encryptAttachment = jest.fn();
