// Минимальная замена нативного XMTP SDK, который Jest не может загрузить.
// Тесты, где XMTP важен, подменяют его своим jest.mock().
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
