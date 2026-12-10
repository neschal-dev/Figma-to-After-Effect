export const ERROR_CODES = [
  "E_BAD_REQUEST",
  "E_BAD_HOST",
  "E_BAD_ORIGIN",
  "E_UNAUTHORIZED",
  "E_PAIRING_FAILED",
  "E_PAIRING_LOCKED",
  "E_NOT_FOUND",
  "E_METHOD_NOT_ALLOWED",
  "E_PROTOCOL_VERSION",
  "E_INVALID_MANIFEST",
  "E_TOO_LARGE",
  "E_LENGTH_REQUIRED",
  "E_SIZE_MISMATCH",
  "E_HASH_MISMATCH",
  "E_FILE_EXISTS",
  "E_INCOMPLETE",
  "E_TRANSFER_EXISTS",
  "E_BAD_STATE",
  "E_BUSY",
  "E_INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  error: { code: ErrorCode; message: string };
}

export class ProtocolError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  constructor(code: ErrorCode, message: string, httpStatus: number) {
    super(message);
    this.name = "ProtocolError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}
