export class DomainError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message?: string, statusCode = 409) {
    super(message ?? code);
    this.name = 'DomainError';
    this.code = code;
    this.statusCode = statusCode;
  }
}
