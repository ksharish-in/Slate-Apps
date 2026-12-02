export interface ApiErrorShape {
  code: string;
  message: string;
}

export class ClientApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ClientApiError';
    this.status = status;
    this.code = code;
  }
}
