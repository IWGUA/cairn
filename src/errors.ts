/**
 * 错误类型。所有可预期的用户错误都走 CairnError，CLI 统一转成退出码 1。
 */
export class CairnError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown, exitCode = 1) {
    super(message);
    this.name = "CairnError";
    this.code = code;
    this.details = details;
    this.exitCode = exitCode;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
